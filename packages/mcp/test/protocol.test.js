/**
 * MCP protocol integration tests — exercises the FULL stack:
 * Client -> InMemoryTransport -> Loreli server -> handler -> real ctx -> tool
 *
 * No mocks. Real Loreli server, real Storage, real BackendRegistry.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Loreli } from '../src/index.js';
import { Storage } from 'loreli/session';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Orchestrator } from 'loreli/orchestrator';
import { Config } from 'loreli/config';
import { createTmpDir, TEST_REPO, skipWithoutToken } from './helpers.js';

describe('MCP protocol integration', function mcpProtocol() {
  let client;
  let loreli;
  let tmpDir;

  before(async function setup() {
    tmpDir = await createTmpDir('loreli-proto-');
    loreli = new Loreli({ home: tmpDir });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await loreli.start(serverTransport);

    client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  after(async function teardown() {
    await client.close();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('connects and client retrieves server version', async function serverInfo() {
    const info = await client.getServerVersion();
    assert.equal(info.name, 'loreli');
    assert.equal(info.version, '0.0.0');
  });

  it('server has instructions loaded', function hasInstructions() {
    const instructions = loreli.loadInstructions();
    assert.equal(typeof instructions, 'string');
    assert.ok(instructions.length > 0);
    assert.ok(instructions.includes('Loreli'));
  });

  it('ctx is created with real dependencies', async function ctxCreated() {
    await loreli.prepared;
    assert.ok(loreli.ctx);
    assert.ok(loreli.ctx.storage instanceof Storage);
    assert.ok(loreli.ctx.identityRegistry instanceof Registry);
    assert.ok(loreli.ctx.backendRegistry instanceof BackendRegistry);
    assert.ok(loreli.ctx.orchestrator instanceof Orchestrator);
    assert.equal(loreli.ctx.hub, null, 'hub starts null before start');
    assert.ok(loreli.ctx.config instanceof Config, 'config should be initialized before start');
  });

  it('accepts configuration in constructor', function configConstructor() {
    const tmp = new Loreli({ repo: 'owner/name', theme: 'transformers', home: tmpDir });
    assert.equal(tmp.config.repo, 'owner/name');
  });

  describe('#listTools', function listTools() {
    it('returns all expected tools', async function allToolsList() {
      const { tools } = await client.listTools();
      const names = tools.map(function name(t) { return t.name; });

      for (const expected of [
        'start', 'environment', 'add_agent', 'agents',
        'start_planning', 'start_work', 'team_status',
        'hitl', 'watch', 'stop',
        'plan', 'pr', 'comment'
      ]) {
        assert.ok(names.includes(expected), `should include ${expected}`);
      }
    });

    it('each tool has a description and inputSchema', async function toolShape() {
      const { tools } = await client.listTools();
      for (const tool of tools) {
        assert.equal(typeof tool.name, 'string');
        assert.equal(typeof tool.description, 'string');
        assert.ok(tool.inputSchema);
      }
    });
  });

  describe('#listPrompts', function listPrompts() {
    it('returns an empty list without -32601 error', async function emptyPromptsList() {
      // MCP clients (especially Claude Code) call listPrompts as part of
      // server discovery. If the server declares prompts capability but
      // has no handler registered, the client gets a -32601 "Method not
      // found" error which it treats as a server failure.
      const { prompts } = await client.listPrompts();
      assert.ok(Array.isArray(prompts), 'should return prompts array');
      assert.equal(prompts.length, 0, 'should be empty when none registered');
    });
  });

  describe('#listResources', function listResources() {
    it('returns an empty list without -32601 error', async function emptyResourcesList() {
      // Same as prompts — declared in capabilities, must have a handler.
      const { resources } = await client.listResources();
      assert.ok(Array.isArray(resources), 'should return resources array');
      assert.equal(resources.length, 0, 'should be empty when none registered');
    });
  });

  describe('MCP readiness marker', function readinessMarker() {
    it('writes .loreli/mcp-ready file in cwd after client initializes', async function readyFile() {
      // The oninitialized callback writes a readiness marker so CLI
      // backends can detect when MCP tools are discoverable. This test
      // connects a fresh client and verifies the file is created.
      const cwd = process.cwd();
      const readyPath = join(cwd, '.loreli', 'mcp-ready');

      // Clean up any leftover marker from previous tests
      try { await rm(readyPath); } catch { /* not present */ }

      // Connect a new client to trigger oninitialized
      const freshLoreli = new Loreli({ home: tmpDir });
      const [ct2, st2] = InMemoryTransport.createLinkedPair();
      await freshLoreli.start(st2);
      const client2 = new Client({ name: 'readiness-test', version: '1.0.0' });
      await client2.connect(ct2);

      // The readiness file should exist after initialization
      await access(readyPath);

      // Cleanup
      await client2.close();
      try { await rm(readyPath); } catch { /* already cleaned */ }
    });
  });

  describe('#callTool — environment', function callEnvironment() {
    it('returns backends, providers, and tmux status via real protocol', async function envTool() {
      const result = await client.callTool({ name: 'environment', arguments: {} });
      assert.ok(result.content);
      assert.equal(result.content[0].type, 'text');

      const data = JSON.parse(result.content[0].text);
      assert.ok(Array.isArray(data.backends));
      assert.ok(Array.isArray(data.providers));
      assert.equal(typeof data.tmux, 'boolean');
    });
  });

  describe('#callTool — pre-start errors', function preStartErrors() {
    it('start_planning returns error when hub not initialized', async function planningNoHub() {
      const result = await client.callTool({
        name: 'start_planning',
        arguments: { repo: 'owner/repo', objective: 'test' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('start'));
    });

    it('start_work returns error when hub not initialized', async function workNoHub() {
      const result = await client.callTool({
        name: 'start_work',
        arguments: { repo: 'owner/repo' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('start'));
    });

    it('plan tool returns hub-not-initialized error without start', async function planNoHub() {
      const result = await client.callTool({
        name: 'plan',
        arguments: { action: 'create', title: 'Bug', body: 'Details' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Hub not initialized'));
    });
  });

  describe('#callTool — agent errors', function agentErrors() {
    it('add_agent returns error when no backend is available', async function addNoBackend() {
      const result = await client.callTool({
        name: 'add_agent',
        arguments: { provider: 'nonexistent', role: 'action' }
      });
      // With unknown provider and no backends, should fail at some point
      // (backend resolution, agent creation, etc.)
      assert.ok(result.isError, `Expected error but got: ${result.content[0].text}`);
    });

    it('agents/check returns not-found for unknown agent', async function healthUnknown() {
      const result = await client.callTool({
        name: 'agents',
        arguments: { action: 'check', name: 'nonexistent-0' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('not found'));
    });

    it('stop/shutdown returns error for unknown agent', async function shutdownUnknown() {
      const result = await client.callTool({
        name: 'stop',
        arguments: { action: 'shutdown', name: 'nonexistent-0' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('not found'));
    });

    it('stop/kill returns error for unknown agent', async function forceKillUnknown() {
      const result = await client.callTool({
        name: 'stop',
        arguments: { action: 'kill', name: 'nonexistent-0' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('not found'));
    });
  });

  describe('hydration gate', function hydrationGate() {
    it('client can list tools before hydration finishes', async function toolsBeforeHydration() {
      // Force hydration code path by setting session env vars.
      // _hydrate() will do actual I/O (storage.load), creating a real
      // async gap where the server must already have tools registered.
      const origSession = process.env.LORELI_SESSION;
      const origAgent = process.env.LORELI_AGENT;
      process.env.LORELI_SESSION = 'gate-test-session';
      process.env.LORELI_AGENT = 'gate-test-agent';

      try {
        const gateTmpDir = await createTmpDir('loreli-gate-');
        const l = new Loreli({ home: gateTmpDir });

        // Connect transport BEFORE awaiting prepared — simulating a
        // client connecting while hydration is still in progress.
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await l.server.connect(st);

        const c = new Client({ name: 'eager', version: '0.0.0' });
        await c.connect(ct);

        // Tools should be listable even before hydration resolves.
        // Currently fails: tools are registered after hydration,
        // so the server has no ListToolsRequestSchema handler yet.
        const { tools } = await c.listTools();
        assert.ok(tools.length > 0, 'tools should be available before hydration');

        // Wait for hydration so cleanup is safe
        await l.prepared;

        await c.close();
        await rm(gateTmpDir, { recursive: true, force: true });
      } finally {
        if (origSession !== undefined) process.env.LORELI_SESSION = origSession;
        else delete process.env.LORELI_SESSION;
        if (origAgent !== undefined) process.env.LORELI_AGENT = origAgent;
        else delete process.env.LORELI_AGENT;
      }
    });

    it('tool exec still works after hydration gate clears', async function execAfterGate() {
      // Even when tools are registered eagerly (before hydration),
      // execution should work correctly once hydration is done.
      // The exec wrapper gates on this.prepared before running tool.exec().
      const origSession = process.env.LORELI_SESSION;
      const origAgent = process.env.LORELI_AGENT;
      process.env.LORELI_SESSION = 'gate-exec-session';
      process.env.LORELI_AGENT = 'gate-exec-agent';

      try {
        const gateTmpDir = await createTmpDir('loreli-gate-exec-');
        const l = new Loreli({ home: gateTmpDir });

        const [ct, st] = InMemoryTransport.createLinkedPair();
        await l.server.connect(st);

        const c = new Client({ name: 'gate-exec', version: '0.0.0' });
        await c.connect(ct);

        // Call a tool — should succeed after hydration gate clears
        const result = await c.callTool({ name: 'environment', arguments: {} });
        assert.ok(!result.isError, 'tool should execute after hydration completes');

        const data = JSON.parse(result.content[0].text);
        assert.ok(Array.isArray(data.backends));

        await l.prepared;
        await c.close();
        await rm(gateTmpDir, { recursive: true, force: true });
      } finally {
        if (origSession !== undefined) process.env.LORELI_SESSION = origSession;
        else delete process.env.LORELI_SESSION;
        if (origAgent !== undefined) process.env.LORELI_AGENT = origAgent;
        else delete process.env.LORELI_AGENT;
      }
    });
  });

  describe('#callTool — team_status', function statusViaProtocol() {
    it('returns dashboard text', async function teamStatus() {
      // Pass no repo — we're testing the protocol/dashboard format,
      // not GitHub integration. Passing repo without hub triggers
      // the "run start first" guard.
      const result = await client.callTool({
        name: 'team_status',
        arguments: {}
      });
      assert.ok(result.content[0].text.includes('Team Status'));
      assert.ok(result.content[0].text.includes('Agents: 0'));
    });
  });

  describe('error handling', function errorHandling() {
    it('returns isError for unknown tool', async function unknownTool() {
      const result = await client.callTool({ name: 'nonexistent_tool', arguments: {} });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Unknown tool'));
    });
  });
});
