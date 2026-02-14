/**
 * MCP protocol integration tests — exercises the FULL stack:
 * Client -> InMemoryTransport -> Loreli server -> handler -> real ctx -> tool
 *
 * No mocks. Real Loreli server, real Storage, real BackendRegistry.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Loreli } from '../src/index.js';
import { Storage } from 'loreli/session';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Orchestrator } from 'loreli/orchestrator';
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
    assert.equal(loreli.ctx.hub, null, 'hub starts null before bootstrap');
    assert.equal(loreli.ctx.config, null, 'config starts null before bootstrap');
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
        'bootstrap', 'environment', 'add_agent', 'list_agents',
        'start_planning', 'start_work', 'escalate', 'team_status',
        'gate', 'watch', 'health_check', 'shutdown_agent', 'force_kill'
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

  describe('#callTool — pre-bootstrap errors', function preBootstrapErrors() {
    it('start_planning returns error when hub not initialized', async function planningNoHub() {
      const result = await client.callTool({
        name: 'start_planning',
        arguments: { repo: 'owner/repo', objective: 'test' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('bootstrap'));
    });

    it('start_work returns error when hub not initialized', async function workNoHub() {
      const result = await client.callTool({
        name: 'start_work',
        arguments: { repo: 'owner/repo' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('bootstrap'));
    });

    it('escalate returns error when hub not initialized', async function escalateNoHub() {
      const result = await client.callTool({
        name: 'escalate',
        arguments: { title: 'Bug', body: 'Details', repo: 'owner/repo' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('bootstrap'));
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

    it('health_check returns not-found for unknown agent', async function healthUnknown() {
      const result = await client.callTool({
        name: 'health_check',
        arguments: { name: 'nonexistent-0' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('not found'));
    });

    it('shutdown_agent returns error for unknown agent', async function shutdownUnknown() {
      const result = await client.callTool({
        name: 'shutdown_agent',
        arguments: { name: 'nonexistent-0' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('not found'));
    });

    it('force_kill returns error for unknown agent', async function forceKillUnknown() {
      const result = await client.callTool({
        name: 'force_kill',
        arguments: { name: 'nonexistent-0' }
      });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('not found'));
    });
  });

  describe('#callTool — team_status', function statusViaProtocol() {
    it('returns dashboard text', async function teamStatus() {
      // Pass no repo — we're testing the protocol/dashboard format,
      // not GitHub integration. Passing repo without hub triggers
      // the "run bootstrap first" guard.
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
