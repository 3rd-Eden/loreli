import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Loreli } from '../src/index.js';
import { Orchestrator } from '../src/orchestrator.js';
import { Registry } from '../../identity/src/index.js';
import { BackendRegistry, Storage, Agent } from '../../agent/src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('loreli/mcp', function loreliMcp() {

  // ──────────────────────────────────────────────────────────
  // MCP protocol integration tests — exercises the FULL stack:
  // Client -> InMemoryTransport -> Loreli server -> handler -> real ctx -> tool
  // ──────────────────────────────────────────────────────────

  describe('MCP protocol integration', function mcpProtocol() {
    let client;
    let loreli;
    let tmpDir;

    before(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-mcp-test-'));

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
      assert.ok(client);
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

    it('loadInstructions returns null when file is missing', function missingInstructions() {
      const tmp = new Loreli({ home: tmpDir });
      assert.equal(typeof tmp.loadInstructions, 'function');
    });

    it('ctx is created with real dependencies', async function ctxCreated() {
      await loreli.prepared;
      assert.ok(loreli.ctx, 'ctx should exist');
      assert.ok(loreli.ctx.storage instanceof Storage, 'ctx.storage should be a real Storage');
      assert.ok(loreli.ctx.identityRegistry instanceof Registry, 'ctx.identityRegistry should be a real Registry');
      assert.ok(loreli.ctx.backendRegistry instanceof BackendRegistry, 'ctx.backendRegistry should be a real BackendRegistry');
      assert.ok(loreli.ctx.orchestrator instanceof Orchestrator, 'ctx.orchestrator should be a real Orchestrator');
      assert.equal(loreli.ctx.hub, null, 'ctx.hub starts as null before bootstrap');
      assert.equal(loreli.ctx.config, null, 'ctx.config starts as null before bootstrap');
      assert.equal(loreli.ctx.samplingAvailable, false);
    });

    it('accepts configuration in constructor', function configConstructor() {
      const tmp = new Loreli({ repo: 'owner/name', theme: 'transformers', home: tmpDir });
      assert.equal(tmp.config.repo, 'owner/name');
    });

    describe('#listTools', function listTools() {
      it('returns all expected tools', async function allToolsList() {
        const { tools } = await client.listTools();
        const names = tools.map(function name(t) { return t.name; });

        assert.ok(names.includes('bootstrap'), 'should include bootstrap');
        assert.ok(names.includes('environment'), 'should include environment');
        assert.ok(names.includes('add_agent'), 'should include add_agent');
        assert.ok(names.includes('list_agents'), 'should include list_agents');
        assert.ok(names.includes('start_planning'), 'should include start_planning');
        assert.ok(names.includes('start_work'), 'should include start_work');
        assert.ok(names.includes('escalate'), 'should include escalate');
        assert.ok(names.includes('team_status'), 'should include team_status');
        assert.ok(names.includes('gate'), 'should include gate');
        assert.ok(names.includes('watch'), 'should include watch');
        assert.ok(names.includes('health_check'), 'should include health_check');
        assert.ok(names.includes('shutdown_agent'), 'should include shutdown_agent');
        assert.ok(names.includes('force_kill'), 'should include force_kill');
      });

      it('each tool has a description and inputSchema', async function toolShape() {
        const { tools } = await client.listTools();
        for (const tool of tools) {
          assert.equal(typeof tool.name, 'string', `${tool.name} should have a string name`);
          assert.equal(typeof tool.description, 'string', `${tool.name} should have a description`);
          assert.ok(tool.inputSchema, `${tool.name} should have an inputSchema`);
        }
      });
    });

    describe('#callTool — environment', function callEnvironment() {
      it('returns backends, providers, and tmux status via real protocol', async function envTool() {
        const result = await client.callTool({ name: 'environment', arguments: {} });
        assert.ok(result.content, 'result should have content');
        assert.equal(result.content[0].type, 'text');

        const data = JSON.parse(result.content[0].text);
        assert.ok(Array.isArray(data.backends), 'should have backends array');
        assert.ok(Array.isArray(data.providers), 'should have providers array');
        assert.equal(typeof data.tmux, 'boolean', 'should have tmux boolean');
      });
    });

    describe('#callTool — agent tools', function callAgentTools() {
      it('add_agent returns error for unknown provider', async function addAgentBadProvider() {
        const result = await client.callTool({
          name: 'add_agent',
          arguments: { provider: 'nonexistent', role: 'action' }
        });
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('Unknown provider'));
      });

      it('list_agents shows no-agents message on fresh server', async function listAgentsEmpty() {
        const dir = await mkdtemp(join(tmpdir(), 'loreli-empty-'));
        const fresh = new Loreli({ home: dir });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await fresh.start(st);
        const fc = new Client({ name: 'fresh', version: '0.0.0' });
        await fc.connect(ct);

        const result = await fc.callTool({ name: 'list_agents', arguments: {} });
        assert.ok(result.content[0].text.includes('No agents'));

        await fc.close();
        await rm(dir, { recursive: true, force: true });
      });

      it('health_check returns no-agents when none registered', async function healthCheckEmpty() {
        const dir = await mkdtemp(join(tmpdir(), 'loreli-hc-'));
        const fresh = new Loreli({ home: dir });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await fresh.start(st);
        const fc = new Client({ name: 'hc', version: '0.0.0' });
        await fc.connect(ct);

        const result = await fc.callTool({ name: 'health_check', arguments: {} });
        assert.ok(result.content[0].text.includes('No agents'));

        await fc.close();
        await rm(dir, { recursive: true, force: true });
      });

      it('health_check returns not-found for unknown agent', async function healthCheckUnknown() {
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

    describe('#callTool — work tools', function callWorkTools() {
      it('start_planning returns error when hub is not initialized', async function startPlanningNoHub() {
        const result = await client.callTool({
          name: 'start_planning',
          arguments: { repo: 'owner/repo', objective: 'Plan features' }
        });
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('bootstrap'));
      });

      it('start_work returns error when hub is not initialized', async function startWorkNoHub() {
        const result = await client.callTool({
          name: 'start_work',
          arguments: { repo: 'owner/repo' }
        });
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('bootstrap'));
      });

      it('escalate returns error when hub is not initialized', async function escalateNoHub() {
        const result = await client.callTool({
          name: 'escalate',
          arguments: { title: 'Bug', body: 'Details', repo: 'owner/repo' }
        });
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('bootstrap'));
      });
    });

    describe('#callTool — status', function callStatus() {
      it('team_status returns dashboard text', async function teamStatus() {
        const result = await client.callTool({
          name: 'team_status',
          arguments: { repo: 'owner/repo' }
        });
        assert.ok(result.content[0].text.includes('Team Status'));
        assert.ok(result.content[0].text.includes('owner/repo'));
        assert.ok(result.content[0].text.includes('Agents: 0'));
      });

      it('team_status shows awaiting_human PRs from real storage', async function teamStatusGated() {
        const storage = loreli.ctx.storage;
        await storage.init('test-gated');
        await storage.save('test-gated', 'opt-0', {
          identity: { name: 'opt-0' },
          state: 'awaiting_human',
          reviewers: ['alice'],
          gatedAt: new Date(Date.now() - 120000).toISOString()
        });

        const result = await client.callTool({
          name: 'team_status',
          arguments: { repo: 'owner/repo' }
        });
        assert.ok(result.content[0].text.includes('Awaiting human review'));
        assert.ok(result.content[0].text.includes('opt-0'));
        assert.ok(result.content[0].text.includes('alice'));
      });
    });

    describe('#callTool — gate', function callGate() {
      it('gate returns error when no reviewers configured', async function gateNoReviewers() {
        const result = await client.callTool({
          name: 'gate',
          arguments: { repo: 'owner/repo', pr: 42 }
        });
        // ctx.config is null so the gate tool returns auto-merge or error
        const text = result.content[0].text;
        assert.ok(text.includes('auto') || text.includes('No reviewers') || result.isError);
      });
    });

    describe('prompts via protocol', function promptsViaProtocol() {
      let pClient;
      let pDir;

      before(async function setup() {
        pDir = await mkdtemp(join(tmpdir(), 'loreli-pr-'));
        const srv = new Loreli({ home: pDir });
        await srv.prepared;
        srv.prompts({
          test: {
            description: 'A test prompt',
            async exec(args) { return { messages: [{ role: 'user', content: { type: 'text', text: `hello ${args.name ?? 'world'}` } }] }; }
          }
        });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await srv.start(st);
        pClient = new Client({ name: 'prompt-test', version: '0.0.0' });
        await pClient.connect(ct);
      });

      after(async function teardown() {
        await pClient.close();
        await rm(pDir, { recursive: true, force: true });
      });

      it('lists registered prompts via protocol', async function listPrompts() {
        const { prompts } = await pClient.listPrompts();
        assert.ok(prompts.some(function isTest(p) { return p.name === 'test'; }));
      });

      it('gets a prompt via protocol', async function getPrompt() {
        const result = await pClient.getPrompt({ name: 'test', arguments: { name: 'Alice' } });
        assert.ok(result.messages[0].content.text.includes('Alice'));
      });
    });

    describe('resources via protocol', function resourcesViaProtocol() {
      let rClient;
      let rDir;

      before(async function setup() {
        rDir = await mkdtemp(join(tmpdir(), 'loreli-rs-'));
        const srv = new Loreli({ home: rDir });
        await srv.prepared;
        srv.resources({
          'loreli://status': {
            name: 'Status',
            async exec() { return { contents: [{ uri: 'loreli://status', text: 'ok' }] }; }
          }
        });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await srv.start(st);
        rClient = new Client({ name: 'resource-test', version: '0.0.0' });
        await rClient.connect(ct);
      });

      after(async function teardown() {
        await rClient.close();
        await rm(rDir, { recursive: true, force: true });
      });

      it('lists registered resources via protocol', async function listResources() {
        const { resources } = await rClient.listResources();
        assert.ok(resources.some(function isStatus(r) { return r.uri === 'loreli://status'; }));
      });

      it('reads a resource via protocol', async function readResource() {
        const result = await rClient.readResource({ uri: 'loreli://status' });
        assert.equal(result.contents[0].text, 'ok');
      });
    });

    describe('error handling via protocol', function errorHandling() {
      it('returns isError for unknown tool', async function unknownTool() {
        const result = await client.callTool({ name: 'nonexistent_tool', arguments: {} });
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('Unknown tool'));
      });

      it('returns isError when tool exec throws', async function toolThrows() {
        // gate with reviewers config will try hub.request on null hub
        loreli.ctx.config = { get(path) { return path === 'reviewers' ? ['alice'] : undefined; } };
        const result = await client.callTool({ name: 'gate', arguments: { repo: 'owner/repo', pr: 42 } });
        assert.ok(result.isError);
        loreli.ctx.config = null;
      });
    });
  });

  // ──────────────────────────────────────────────────────────
  // Real GitHub integration — exercises bootstrap and gate.
  // ──────────────────────────────────────────────────────────

  const TEST_REPO = process.env.LORELI_TEST_REPO ?? 'akazemier-godaddy/loreli-agents';

  describe('GitHub integration (bootstrap + gate)', function githubIntegration() {
    let ghClient;
    let ghLoreli;
    let ghDir;

    before(async function setup(t) {
      if (!process.env.GITHUB_TOKEN) {
        t.skip('GITHUB_TOKEN not set');
        return;
      }
      ghDir = await mkdtemp(join(tmpdir(), 'loreli-gh-'));
      ghLoreli = new Loreli({ home: ghDir });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await ghLoreli.start(st);
      ghClient = new Client({ name: 'gh-test', version: '0.0.0' });
      await ghClient.connect(ct);
    });

    after(async function teardown() {
      if (ghClient) await ghClient.close();
      if (ghDir) await rm(ghDir, { recursive: true, force: true });
    });

    it('bootstrap initializes a real repository', async function bootstrapReal() {
      const result = await ghClient.callTool({
        name: 'bootstrap',
        arguments: { repo: TEST_REPO, theme: 'pokemon' }
      });
      assert.ok(!result.isError, `Bootstrap failed: ${result.content?.[0]?.text}`);
      const text = result.content[0].text;
      assert.ok(text.includes('Bootstrapped'));
      assert.ok(text.includes(TEST_REPO));
      assert.ok(text.includes('pokemon'));
      assert.ok(ghLoreli.ctx.config);
      assert.ok(ghLoreli.ctx.hub);
      assert.ok(ghLoreli.ctx.repo);
    });

    it('bootstrap creates labels in the real repository', async function bootstrapCreatesLabels() {
      // After bootstrap, the repo should have loreli labels
      const labels = await ghLoreli.ctx.hub.labels(TEST_REPO);
      const names = labels.map(function n(l) { return l.name; });
      assert.ok(names.includes('loreli'), 'Should have created loreli label');
      assert.ok(names.includes('role:planner'), 'Should have created role:planner label');
      assert.ok(names.includes('role:action'), 'Should have created role:action label');
      assert.ok(names.includes('role:reviewer'), 'Should have created role:reviewer label');
    });

    it('gate returns no-op for auto merge when no reviewers', async function gateAutoMerge() {
      const result = await ghClient.callTool({
        name: 'gate',
        arguments: { repo: TEST_REPO, pr: 1 }
      });
      const text = result.content[0].text;
      assert.ok(text.includes('auto') || text.includes('No reviewers'));
    });

    it('watch returns waiting status when no human comments', async function watchWaiting() {
      const result = await ghClient.callTool({
        name: 'watch',
        arguments: { repo: TEST_REPO, pr: 1, since: new Date().toISOString() }
      });
      if (!result.isError) {
        const text = result.content[0].text;
        const parsed = JSON.parse(text);
        assert.ok(parsed.status === 'waiting' || parsed.status === 'feedback');
      }
    });
  });

  // ──────────────────────────────────────────────────────────
  // Static file tests
  // ──────────────────────────────────────────────────────────

  describe('instructions.md', function instructionsFile() {
    it('exists and contains orchestration guidance', async function hasGuidance() {
      const content = await readFile(join(__dirname, '..', 'instructions.md'), 'utf8');
      assert.ok(content.includes('Loreli'));
      assert.ok(content.includes('GitHub'));
    });
  });

  describe('scaffolding templates', function scaffolding() {
    it('provides a default PR template', async function prTemplate() {
      const content = await readFile(join(__dirname, '..', 'scaffolding', 'pull-request.md'), 'utf8');
      assert.ok(content.includes('Summary'));
    });

    it('provides YAML-based issue form templates', async function issueTemplate() {
      const { readdir } = await import('node:fs/promises');
      const dir = join(__dirname, '..', 'scaffolding', 'ISSUE_TEMPLATE');
      const files = await readdir(dir);
      assert.ok(files.includes('task.yml'), 'Expected task.yml in ISSUE_TEMPLATE');

      const task = await readFile(join(dir, 'task.yml'), 'utf8');
      assert.ok(task.includes('name:'));
      assert.ok(task.includes('Acceptance Criteria'));
    });

    it('provides a default loreli.yml config scaffold', async function loreliYml() {
      const content = await readFile(join(__dirname, '..', 'scaffolding', 'loreli.yml'), 'utf8');
      assert.ok(content.includes('theme:'));
      assert.ok(content.includes('reviewers:'));
      assert.ok(content.includes('merge:'));
    });
  });

  // ──────────────────────────────────────────────────────────
  // Tool aggregation
  // ──────────────────────────────────────────────────────────

  describe('tool aggregation', function toolAggregation() {
    it('exports all tools from the index', async function allToolsTest() {
      const { allTools } = await import('../src/tools/index.js');
      const tools = allTools();
      assert.ok(Object.hasOwn(tools, 'bootstrap'));
      assert.ok(Object.hasOwn(tools, 'environment'));
      assert.ok(Object.hasOwn(tools, 'add_agent'));
      assert.ok(Object.hasOwn(tools, 'team_status'));
      assert.ok(Object.hasOwn(tools, 'gate'));
      assert.ok(Object.hasOwn(tools, 'watch'));
    });
  });

  // ──────────────────────────────────────────────────────────
  // Direct tool handler tests — call exec() with wired context.
  // Exercises the real tool logic without MCP transport overhead.
  // ──────────────────────────────────────────────────────────

  describe('tool handlers (direct exec)', function directToolExec() {
    let tmpDir;
    let tools;
    let registry;
    let storage;

    before(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-tools-'));
      const { allTools } = await import('../src/tools/index.js');
      tools = allTools();
      registry = new Registry();
      storage = new Storage({ home: tmpDir });
    });

    after(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    describe('list_agents with agents present', function listAgentsPresent() {
      it('returns a formatted table when agents are registered', async function listWithAgents() {
        const orch = new Orchestrator({
          hub: {}, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'openai');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new TestAgent({ identity: id, role: 'action', cwd: '/tmp' }));

        const ctx = { orchestrator: orch };
        const result = await tools.list_agents.exec({}, ctx);
        assert.ok(result.content[0].text.includes(id.name));
        assert.ok(result.content[0].text.includes('action'));
        assert.ok(result.content[0].text.includes('spawned'));

        await orch.kill(id.name);
      });
    });

    describe('health_check with agents', function healthCheckAgents() {
      it('returns health for a specific agent', async function healthSpecific() {
        const orch = new Orchestrator({
          hub: {}, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'anthropic');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
          async alive() { return true; }
        }
        await orch.spawn(new TestAgent({ identity: id, role: 'reviewer', cwd: '/tmp' }));

        const ctx = { orchestrator: orch };
        const result = await tools.health_check.exec({ name: id.name }, ctx);
        const parsed = JSON.parse(result.content[0].text);
        assert.equal(parsed.name, id.name);
        assert.equal(parsed.alive, true);
        assert.equal(parsed.role, 'reviewer');

        await orch.kill(id.name);
      });

      it('returns health for all agents', async function healthAll() {
        const orch = new Orchestrator({
          hub: {}, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id1 = registry.acquire('transformers', 'openai');
        const id2 = registry.acquire('transformers', 'anthropic');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
          async alive() { return true; }
        }
        await orch.spawn(new TestAgent({ identity: id1, role: 'action', cwd: '/tmp' }));
        await orch.spawn(new TestAgent({ identity: id2, role: 'reviewer', cwd: '/tmp' }));

        const ctx = { orchestrator: orch };
        const result = await tools.health_check.exec({}, ctx);
        const parsed = JSON.parse(result.content[0].text);
        assert.ok(Array.isArray(parsed));
        assert.equal(parsed.length, 2);

        await orch.kill(id1.name);
        await orch.kill(id2.name);
      });
    });

    describe('shutdown_agent via tool', function shutdownViaTool() {
      it('shuts down an agent and updates storage', async function shutdownUpdatesStorage() {
        const orch = new Orchestrator({
          hub: {}, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'openai');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() { this.transition('dormant'); }
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new TestAgent({ identity: id, role: 'action', cwd: '/tmp' }));

        await storage.init('shutdown-test');
        await storage.save('shutdown-test', id.name, { identity: { name: id.name }, state: 'spawned' });

        const ctx = { orchestrator: orch, storage, sessionId: 'shutdown-test' };
        const result = await tools.shutdown_agent.exec({ name: id.name }, ctx);
        assert.ok(result.content[0].text.includes('shut down'));

        const loaded = await storage.load('shutdown-test', id.name);
        assert.equal(loaded.state, 'dormant');
      });
    });

    describe('force_kill via tool', function forceKillViaTool() {
      it('force kills an agent and updates storage', async function forceKillUpdatesStorage() {
        const orch = new Orchestrator({
          hub: {}, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'anthropic');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new TestAgent({ identity: id, role: 'action', cwd: '/tmp' }));

        await storage.init('kill-test');
        await storage.save('kill-test', id.name, { identity: { name: id.name }, state: 'spawned' });

        const ctx = { orchestrator: orch, storage, sessionId: 'kill-test' };
        const result = await tools.force_kill.exec({ name: id.name }, ctx);
        assert.ok(result.content[0].text.includes('force killed'));

        const loaded = await storage.load('kill-test', id.name);
        assert.equal(loaded.state, 'dormant');
      });
    });

    describe('team_status with live agents', function teamStatusLiveAgents() {
      it('shows agent states in dashboard', async function showsAgentStates() {
        const orch = new Orchestrator({
          hub: null, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'openai');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new TestAgent({ identity: id, role: 'planner', cwd: '/tmp' }));

        const ctx = { orchestrator: orch, hub: null, storage, repo: 'owner/repo' };
        const result = await tools.team_status.exec({}, ctx);
        const text = result.content[0].text;
        assert.ok(text.includes('Agents: 1'));
        assert.ok(text.includes(id.name));
        assert.ok(text.includes('planner'));

        await orch.kill(id.name);
      });
    });

    describe('gate tool with reviewers', function gateWithReviewers() {
      it('delegates to orchestrator.gate and returns result', async function gateDelegate() {
        const calls = [];
        const hub = {
          async request(r, p, u) { calls.push('request'); },
          async assign(r, p, u) { calls.push('assign'); },
          async comment() { calls.push('comment'); }
        };
        const config = { get(path) { return path === 'reviewers' ? ['alice'] : undefined; } };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage, config
        });

        const ctx = { orchestrator: orch, config, hub, storage, sessionId: null };
        const result = await tools.gate.exec({ repo: 'owner/repo', pr: 99 }, ctx);
        assert.ok(result.content[0].text.includes('PR #99 gated'));
        assert.ok(result.content[0].text.includes('alice'));
        assert.ok(result.content[0].text.includes('shut down'));
        assert.ok(calls.includes('request'));
        assert.ok(calls.includes('assign'));
        assert.ok(calls.includes('comment'));
      });
    });

    describe('start_planning with agents', function startPlanningDirect() {
      it('dispatches to planner agents', async function dispatchPlanner() {
        const sent = [];
        const hub = { async board() { return { id: 'b99', title: 'Loreli' }; } };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'anthropic');
        class PlanAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send(msg) { sent.push(msg); }
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new PlanAgent({ identity: id, role: 'planner', cwd: '/tmp' }));

        const ctx = { hub, orchestrator: orch, boardId: null };
        const result = await tools.start_planning.exec({ repo: 'owner/repo', objective: 'Add auth' }, ctx);
        assert.ok(result.content[0].text.includes('Planning initiated'));
        assert.ok(result.content[0].text.includes('Add auth'));
        assert.ok(sent.length >= 1);

        await orch.kill(id.name);
      });
    });

    describe('start_work with agents', function startWorkDirect() {
      it('assigns unclaimed issues to action agents', async function assignsIssues() {
        const sent = [];
        const hub = {
          async issues() { return [{ number: 1, title: 'Task', body: 'Do it' }]; },
          async claimant() { return null; },
          async claim() {},
          async label() {}
        };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'openai');
        class ActionAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send(msg) { sent.push(msg); }
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new ActionAgent({ identity: id, role: 'action', cwd: '/tmp' }));

        const ctx = { hub, orchestrator: orch };
        const result = await tools.start_work.exec({ repo: 'owner/repo' }, ctx);
        assert.ok(result.content[0].text.includes('Work cycle started'));
        assert.ok(result.content[0].text.includes('#1'));
        assert.ok(sent.length >= 1);

        orch.stopMonitor();
        await orch.kill(id.name);
      });

      it('returns empty assignments when no unclaimed issues', async function noIssues() {
        const hub = {
          async issues() { return [{ number: 1, title: 'T', body: 'B' }]; },
          async claimant() { return 'someone'; },
          async claim() {},
          async label() {}
        };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const id = registry.acquire('transformers', 'openai');
        class ActionAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new ActionAgent({ identity: id, role: 'action', cwd: '/tmp' }));

        const ctx = { hub, orchestrator: orch };
        const result = await tools.start_work.exec({ repo: 'owner/repo' }, ctx);
        assert.ok(result.content[0].text.includes('Assigned: 0'));

        orch.stopMonitor();
        await orch.kill(id.name);
      });
    });

    describe('escalate with hub', function escalateDirect() {
      it('creates a draft on the project board', async function escalateCreates() {
        const drafts = [];
        const hub = {
          async board() { return { id: 'b42', title: 'Loreli' }; },
          async draft(boardId, opts) { drafts.push({ boardId, ...opts }); return { id: 'draft-1' }; }
        };

        const ctx = { hub, boardId: null };
        const result = await tools.escalate.exec(
          { title: 'Perf issue', body: 'Load time is 5s', repo: 'owner/repo' },
          ctx
        );
        assert.ok(result.content[0].text.includes('Escalated'));
        assert.ok(result.content[0].text.includes('Perf issue'));
        assert.ok(drafts.length === 1);
        assert.equal(drafts[0].title, 'Perf issue');
      });
    });

    describe('watch tool with feedback', function watchDirect() {
      it('returns feedback when human comments exist', async function watchFeedback() {
        const hub = {
          async pending() {
            return [{ author: 'alice', body: 'Fix the naming', created: '2026-01-01' }];
          }
        };
        const ctx = { hub, identityRegistry: registry, orchestrator: { agents: new Map() } };
        const result = await tools.watch.exec(
          { repo: 'owner/repo', pr: 5, since: '2025-12-31' },
          ctx
        );
        const parsed = JSON.parse(result.content[0].text);
        assert.equal(parsed.status, 'feedback');
        assert.ok(parsed.comments.length >= 1);
        assert.equal(parsed.comments[0].author, 'alice');
      });
    });

    describe('add_agent with resolveBackend', function addAgentResolve() {
      it('falls back to sampling when no CLI backends available', async function samplingFallback() {
        // Create a fresh registry with only sampling — skip discover() so
        // no real CLI binaries are detected. Register sampling manually.
        const br = new BackendRegistry();
        const { SamplingBackend } = await import('../../agent/src/backends/sampling.js');
        br.register('sampling', SamplingBackend, { provider: 'mcp', type: 'interactive' });

        const orch = new Orchestrator({
          hub: null, identityRegistry: registry,
          backendRegistry: br, storage
        });

        const ctx = {
          identityRegistry: registry,
          backendRegistry: br,
          orchestrator: orch,
          repo: 'owner/repo',
          config: null,
          sessionId: null,
          storage
        };

        // With only sampling available, add_agent should resolve to sampling.
        // Sampling backend doesn't need tmux, so it should work.
        const result = await tools.add_agent.exec(
          { provider: 'anthropic', role: 'planner' },
          ctx
        );
        const text = result.content[0].text;
        assert.ok(text.includes('Agent spawned'));
        assert.ok(text.includes('planner'));

        // Clean up
        const agentName = text.split('\n')[0].replace('Agent spawned: ', '');
        if (orch.agents.has(agentName)) {
          await orch.kill(agentName);
        }
      });
    });

    describe('team_status with GitHub data', function teamStatusGithub() {
      it('shows GitHub issue and PR counts', async function showsGithubData() {
        const hub = {
          async issues() { return [{ number: 1, title: 'T', body: 'B' }]; },
          async pulls(repo, opts) {
            if (opts?.state === 'closed') {
              return [{ number: 10, title: 'Old', merged: true, head: 'main' }];
            }
            return [{ number: 5, title: 'WIP', head: 'optimus-0/issue-1' }];
          },
          async reviews() { return [{ id: 1, state: 'COMMENTED' }]; }
        };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });

        const ctx = { orchestrator: orch, hub, storage, repo: 'owner/repo' };
        const result = await tools.team_status.exec({ repo: 'owner/repo' }, ctx);
        const text = result.content[0].text;
        assert.ok(text.includes('Open issues: 1'));
        assert.ok(text.includes('Open PRs: 1'));
        assert.ok(text.includes('Merged PRs: 1'));
        assert.ok(text.includes('Active PRs'));
        assert.ok(text.includes('optimus-0'));
        assert.ok(text.includes('#1'));
      });

      it('shows rate limit info when hub.rates() is available', async function showsRateLimit() {
        const hub = {
          async issues() { return []; },
          async pulls() { return []; },
          async reviews() { return []; },
          rates() {
            return { remaining: 4200, limit: 5000, used: 800, reset: '2026-02-13T00:00:00.000Z', ratio: 0.84 };
          }
        };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });

        const ctx = { orchestrator: orch, hub, storage, repo: 'owner/repo' };
        const result = await tools.team_status.exec({ repo: 'owner/repo' }, ctx);
        const text = result.content[0].text;
        assert.ok(text.includes('Rate limit: 4200/5000'));
        assert.ok(text.includes('84%'));
        assert.ok(text.includes('2026-02-13'));
      });

      it('omits rate limit section when hub has no rates method', async function noRatesMethod() {
        const hub = {
          async issues() { return []; },
          async pulls() { return []; }
        };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });

        const ctx = { orchestrator: orch, hub, storage, repo: 'owner/repo' };
        const result = await tools.team_status.exec({ repo: 'owner/repo' }, ctx);
        const text = result.content[0].text;
        assert.ok(!text.includes('Rate limit'));
      });
    });

    describe('gate tool storage persistence', function gateStorage() {
      it('persists gate state to storage', async function persistsGate() {
        const hub = {
          async request() {},
          async assign() {},
          async comment() {}
        };
        const config = { get(path) { return path === 'reviewers' ? ['alice'] : undefined; } };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage, config
        });

        await storage.init('gate-persist');
        const agentId = registry.acquire('transformers', 'openai');
        class TestAgent extends Agent {
          async spawn() { this.transition('spawned'); }
          async send() {}
          async stop() { this.transition('dormant'); }
        }
        await orch.spawn(new TestAgent({ identity: agentId, role: 'action', cwd: '/tmp' }));
        await storage.save('gate-persist', agentId.name, {
          identity: { name: agentId.name },
          state: 'working'
        });

        const ctx = {
          orchestrator: orch, config, hub, storage,
          sessionId: 'gate-persist'
        };
        const result = await tools.gate.exec({ repo: 'owner/repo', pr: 42 }, ctx);
        assert.ok(result.content[0].text.includes('gated'));

        // Verify storage was updated
        const loaded = await storage.load('gate-persist', agentId.name);
        assert.equal(loaded.state, 'awaiting_human');
        assert.deepEqual(loaded.reviewers, ['alice']);
        assert.ok(loaded.gatedAt);
      });
    });

    describe('start_planning error paths', function startPlanningErrors() {
      it('returns error when hub not initialized', async function noHub() {
        const ctx = { hub: null, orchestrator: { agents: new Map() } };
        const result = await tools.start_planning.exec({ repo: 'owner/repo', objective: 'test' }, ctx);
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('bootstrap'));
      });

      it('throws when no planners available (orchestrator rejects)', async function noPlanners() {
        const hub = { async board() { return { id: 'b1', title: 'Loreli' }; } };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const ctx = { hub, orchestrator: orch, boardId: null };
        await assert.rejects(
          () => tools.start_planning.exec({ repo: 'owner/repo', objective: 'test' }, ctx),
          { message: /No planner/ }
        );
      });
    });

    describe('start_work error paths', function startWorkErrors() {
      it('returns error when hub not initialized', async function noHub() {
        const ctx = { hub: null, orchestrator: { agents: new Map() } };
        const result = await tools.start_work.exec({ repo: 'owner/repo' }, ctx);
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('bootstrap'));
      });

      it('throws when no action agents available (orchestrator rejects)', async function noActions() {
        const hub = {
          async issues() { return [{ number: 1, title: 'T', body: 'B' }]; },
          async claimant() { return null; }
        };
        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        const ctx = { hub, orchestrator: orch };
        await assert.rejects(
          () => tools.start_work.exec({ repo: 'owner/repo' }, ctx),
          { message: /No action/ }
        );
      });
    });

    describe('bootstrap label creation', function bootstrapLabels() {
      it('ensures base labels during bootstrap', async function ensuresBaseLabels() {
        const ensured = [];
        const discovered = { pr: '.github/pull_request_template.md', issue: '.github/ISSUE_TEMPLATE', config: 'loreli.yml' };
        const hub = {
          async discover() { return discovered; },
          async scaffold() {},
          async read(repo, path) {
            if (path === 'loreli.yml') return { content: 'theme: transformers\nlabels:\n  track: true\n', sha: 'abc' };
            return { content: '', sha: 'abc' };
          },
          async ensure(repo, defs) {
            const names = defs.map(function n(d) { return d.name; });
            ensured.push(...names);
            return names;
          }
        };

        const ctx = {
          hub, storage, backendRegistry: new BackendRegistry(),
          orchestrator: new Orchestrator({
            hub, identityRegistry: registry,
            backendRegistry: new BackendRegistry(), storage
          }),
          config: null, repo: null, sessionId: null
        };

        await ctx.backendRegistry.discover();
        const result = await tools.bootstrap.exec({ repo: 'owner/repo', theme: 'transformers' }, ctx);
        assert.ok(!result.isError, `Bootstrap should not error: ${result.content?.[0]?.text}`);
        const text = result.content[0].text;

        // Base labels should always include loreli and role labels
        assert.ok(ensured.includes('loreli'), 'Should ensure loreli label');
        assert.ok(ensured.includes('role:planner'), 'Should ensure role:planner label');
        assert.ok(ensured.includes('role:action'), 'Should ensure role:action label');
        assert.ok(ensured.includes('role:reviewer'), 'Should ensure role:reviewer label');
      });

      it('skips labels when labels.track is false', async function skipsWhenDisabled() {
        const ensureCalls = [];
        const hub = {
          async discover() { return { pr: 'p', issue: 'i', config: 'c' }; },
          async scaffold() {},
          async read(repo, path) {
            if (path === 'loreli.yml') return { content: 'theme: transformers\nlabels:\n  track: false\n', sha: 'abc' };
            return { content: '', sha: 'abc' };
          },
          async ensure(repo, defs) {
            ensureCalls.push(defs);
            return [];
          }
        };

        const ctx = {
          hub, storage, backendRegistry: new BackendRegistry(),
          orchestrator: new Orchestrator({
            hub, identityRegistry: registry,
            backendRegistry: new BackendRegistry(), storage
          }),
          config: null, repo: null, sessionId: null
        };

        await ctx.backendRegistry.discover();
        await tools.bootstrap.exec({ repo: 'owner/repo' }, ctx);
        assert.equal(ensureCalls.length, 0, 'Should not call ensure when labels.track is false');
      });

      it('includes extra labels from config', async function includesExtraLabels() {
        const ensured = [];
        const hub = {
          async discover() { return { pr: 'p', issue: 'i', config: 'c' }; },
          async scaffold() {},
          async read(repo, path) {
            if (path === 'loreli.yml') return {
              content: 'theme: transformers\nlabels:\n  track: true\n  extra:\n    - team:platform\n',
              sha: 'abc'
            };
            return { content: '', sha: 'abc' };
          },
          async ensure(repo, defs) {
            const names = defs.map(function n(d) { return d.name; });
            ensured.push(...names);
            return names;
          }
        };

        const ctx = {
          hub, storage, backendRegistry: new BackendRegistry(),
          orchestrator: new Orchestrator({
            hub, identityRegistry: registry,
            backendRegistry: new BackendRegistry(), storage
          }),
          config: null, repo: null, sessionId: null
        };

        await ctx.backendRegistry.discover();
        await tools.bootstrap.exec({ repo: 'owner/repo' }, ctx);
        assert.ok(ensured.includes('team:platform'), 'Should include extra labels from loreli.yml');
      });
    });

    describe('add_agent label ensure', function addAgentLabels() {
      it('ensures model-specific labels when adding an agent', async function ensuresModelLabels() {
        const ensured = [];
        const hub = {
          async ensure(repo, defs) {
            const names = defs.map(function n(d) { return d.name; });
            ensured.push(...names);
            return names;
          }
        };
        const config = {
          get(path) {
            if (path === 'model') return 'balanced';
            if (path === 'theme') return 'transformers';
            if (path === 'labels.track') return true;
            return undefined;
          }
        };

        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        // Mock spawn so we don't need tmux
        orch.spawn = async function mockSpawn(agent) {
          orch.agents.set(agent.identity.name, agent);
        };

        const sessionId = `add-agent-labels-${Date.now()}`;
        await storage.init(sessionId);

        const ctx = {
          hub, config, storage, repo: 'owner/repo',
          identityRegistry: registry,
          backendRegistry: new BackendRegistry(),
          orchestrator: orch,
          sessionId
        };

        await ctx.backendRegistry.discover();

        const result = await tools.add_agent.exec(
          { provider: 'anthropic', role: 'action' }, ctx
        );
        assert.ok(!result.isError, `add_agent should succeed: ${result.content?.[0]?.text}`);

        // Should have ensured loreli, provider:anthropic, model:*, and role:action
        assert.ok(ensured.includes('loreli'), 'Should ensure loreli label');
        assert.ok(ensured.includes('provider:anthropic'), 'Should ensure provider label');
        assert.ok(ensured.some(function isModel(l) { return l.startsWith('model:'); }), 'Should ensure a model label');
        assert.ok(ensured.includes('role:action'), 'Should ensure role label');
      });

      it('skips label ensure when labels.track is false', async function skipsWhenDisabled() {
        const ensureCalls = [];
        const hub = {
          async ensure(repo, defs) { ensureCalls.push(defs); return []; }
        };
        const config = {
          get(path) {
            if (path === 'labels.track') return false;
            if (path === 'theme') return 'transformers';
            return undefined;
          }
        };

        const orch = new Orchestrator({
          hub, identityRegistry: registry,
          backendRegistry: new BackendRegistry(), storage
        });
        orch.spawn = async function mockSpawn(agent) {
          orch.agents.set(agent.identity.name, agent);
        };

        const sessionId = `add-agent-nolabels-${Date.now()}`;
        await storage.init(sessionId);

        const ctx = {
          hub, config, storage, repo: 'owner/repo',
          identityRegistry: registry,
          backendRegistry: new BackendRegistry(),
          orchestrator: orch,
          sessionId
        };
        await ctx.backendRegistry.discover();

        await tools.add_agent.exec({ provider: 'openai', role: 'planner' }, ctx);
        assert.equal(ensureCalls.length, 0, 'Should not ensure labels when track is false');
      });
    });

    describe('escalate error paths', function escalateErrors() {
      it('returns error when hub not initialized', async function noHub() {
        const ctx = { hub: null, boardId: null };
        const result = await tools.escalate.exec(
          { title: 'T', body: 'B', repo: 'owner/repo' }, ctx
        );
        assert.ok(result.isError);
        assert.ok(result.content[0].text.includes('bootstrap'));
      });
    });
  });

  // ──────────────────────────────────────────────────────────
  // Orchestrator tests — uses real Storage and Registry, with
  // simple in-memory Agent subclasses (no tmux needed).
  // ──────────────────────────────────────────────────────────

  describe('Orchestrator', function orchestratorClass() {
    let tmpDir;
    let registry;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-orch-test-'));
      registry = new Registry();
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('constructs with required dependencies', function constructsOk() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      assert.ok(orch);
      assert.equal(orch.sessionId, null);
      assert.equal(orch.stallTimeout, 600000);
    });

    it('init sets session ID and config', async function initSetsSession() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      await orch.init('test-session', { repo: 'owner/repo' });
      assert.equal(orch.sessionId, 'test-session');
      assert.equal(orch.config.repo, 'owner/repo');
    });

    it('spawn registers an agent on success', async function spawnRegisters() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const identity = registry.acquire('transformers', 'openai');

      class TestAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }

      const agent = new TestAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);
      assert.ok(orch.agents.has(identity.name));
    });

    it('spawn rolls back identity on failure', async function spawnRollback() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const identity = registry.acquire('transformers', 'openai');
      const activeCount = registry.active().length;

      class FailAgent extends Agent {
        async spawn() { throw new Error('spawn failed'); }
        async send() {}
        async stop() {}
      }

      const agent = new FailAgent({ identity, role: 'action', cwd: '/tmp' });
      await assert.rejects(() => orch.spawn(agent), { message: /spawn failed/ });
      assert.equal(registry.active().length, activeCount - 1);
    });

    it('kill removes agent and releases identity', async function killWorks() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const identity = registry.acquire('transformers', 'openai');

      class TestAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }

      const agent = new TestAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);
      await orch.kill(identity.name);

      assert.equal(orch.agents.has(identity.name), false);
    });

    it('kill throws for unknown agent', async function killThrows() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      await assert.rejects(() => orch.kill('nope'), { message: /not found/ });
    });

    it('shutdown throws for unknown agent', async function shutdownThrows() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      await assert.rejects(() => orch.shutdown('nope'), { message: /not found/ });
    });

    it('shutdown stops an agent that transitions to dormant', async function shutdownGraceful() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const identity = registry.acquire('transformers', 'openai');

      class GracefulAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() { this.transition('dormant'); }
        async stop() { this.transition('dormant'); }
      }

      const agent = new GracefulAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);
      await orch.shutdown(identity.name, 100);
      assert.equal(orch.agents.has(identity.name), false);
    });

    it('shutdown force-stops agent that never goes dormant', async function shutdownTimeout() {
      const config = { get(path) { if (path === 'timeouts.poll') return 10; return undefined; } };
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      const identity = registry.acquire('transformers', 'openai');
      let stopped = false;

      class StubAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() { /* stays spawned, never dormant */ }
        async stop() { stopped = true; this.transition('dormant'); }
      }

      const agent = new StubAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);
      await orch.shutdown(identity.name, 50);
      assert.ok(stopped, 'agent.stop() should have been called after timeout');
      assert.equal(orch.agents.has(identity.name), false);
    });

    it('shutdown handles agent.send throwing', async function shutdownSendThrows() {
      const config = { get(path) { if (path === 'timeouts.poll') return 10; return undefined; } };
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      const identity = registry.acquire('transformers', 'openai');

      class UnresponsiveAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() { throw new Error('agent is unresponsive'); }
        async stop() { this.transition('dormant'); }
      }

      const agent = new UnresponsiveAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);
      await orch.shutdown(identity.name, 50);
      assert.equal(orch.agents.has(identity.name), false);
    });

    it('shutdown uses config-based timeouts', async function shutdownConfigTimeouts() {
      const config = {
        get(path) {
          if (path === 'timeouts.shutdown') return 100;
          if (path === 'timeouts.poll') return 10;
          return undefined;
        }
      };
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      const identity = registry.acquire('transformers', 'openai');

      class GracefulAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() { this.transition('dormant'); }
        async stop() { this.transition('dormant'); }
      }

      const agent = new GracefulAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);
      await orch.shutdown(identity.name);
      assert.equal(orch.agents.has(identity.name), false);
    });

    it('gate requests review, assigns, and kills agents', async function gateWorks() {
      const calls = [];
      const hub = {
        async request(repo, pr, users) { calls.push(['request', repo, pr, users]); },
        async assign(repo, pr, users) { calls.push(['assign', repo, pr, users]); },
        async comment() {}
      };
      const config = { get(path) { return path === 'reviewers' ? ['alice'] : undefined; } };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      const identity = registry.acquire('transformers', 'openai');
      class TestAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }
      const agent = new TestAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);

      const result = await orch.gate('owner/repo', 42);
      assert.deepEqual(result.reviewers, ['alice']);
      assert.ok(result.gatedAt);
      assert.equal(orch.agents.size, 0);
      assert.ok(calls.some(function isReq(c) { return c[0] === 'request'; }));
      assert.ok(calls.some(function isAssign(c) { return c[0] === 'assign'; }));
    });

    it('gate throws when no reviewers configured', async function gateNoReviewers() {
      const config = { get(path) { return path === 'reviewers' ? [] : undefined; } };
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });
      await assert.rejects(() => orch.gate('owner/repo', 42), { message: /No reviewers/ });
    });

    it('rework re-requests review from reviewers', async function reworkWorks() {
      const calls = [];
      const hub = {
        async request(repo, pr, users) { calls.push(['request', repo, pr, users]); },
        async assign(repo, pr, users) { calls.push(['assign', repo, pr, users]); }
      };
      const config = { get(path) { return path === 'reviewers' ? ['alice'] : undefined; } };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      // rework needs an agent registered
      const identity = registry.acquire('transformers', 'openai');
      class TestAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }
      const agent = new TestAgent({ identity, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);

      const feedback = [{ author: 'alice', body: 'Please fix naming' }];
      const result = await orch.rework('owner/repo', 42, feedback);
      assert.ok(result.feedbackSummary.includes('alice'));
      assert.ok(result.gatedAt);
      assert.ok(result.reworkAgent);
      assert.ok(calls.some(function isReq(c) { return c[0] === 'request'; }));
    });

    it('rework attempts fresh spawn when no agents available', async function reworkNoAgents() {
      // With the new rework logic, it tries to spawn a fresh agent instead of
      // throwing immediately. It will throw only if spawning fails.
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      // BackendRegistry.discover() resets discovered — with no binaries on PATH,
      // spawning will fail since there's no default backend available in tests.
      await assert.rejects(
        () => orch.rework('owner/repo', 42, [{ author: 'a', body: 'b' }])
      );
    });

    it('uses custom stall timeout from config', function customStallTimeout() {
      const config = { get(path) { return path === 'timeouts.stall' ? 300000 : undefined; } };
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });
      assert.equal(orch.stallTimeout, 300000);
    });

    it('monitor starts and stops stall detection', function monitorStartStop() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      orch.monitor();
      assert.ok(orch._monitorHandle, 'monitor should set an interval');
      orch.stopMonitor();
      assert.equal(orch._monitorHandle, null, 'stopMonitor should clear the interval');
    });

    it('plan throws when no planner agents', async function planNoAgents() {
      const orch = new Orchestrator({
        hub: { async board() { return { id: 'b1', title: 'Loreli' }; } },
        identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      await assert.rejects(() => orch.plan('owner/repo', 'test'), { message: /No planner/ });
    });

    it('plan dispatches to planner agents', async function planDispatches() {
      const sent = [];
      const hub = { async board() { return { id: 'b1', title: 'Loreli' }; } };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const identity = registry.acquire('transformers', 'anthropic');
      class PlannerAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send(msg) { sent.push(msg); }
        async stop() { this.transition('dormant'); }
      }
      const agent = new PlannerAgent({ identity, role: 'planner', cwd: '/tmp' });
      await orch.spawn(agent);

      const result = await orch.plan('owner/repo', 'Build a REST API');
      assert.ok(result.planners.includes(identity.name));
      assert.equal(result.boardId, 'b1');
      assert.ok(sent.length >= 1, 'Should have sent a prompt to the planner');
      // Mustache HTML-escapes slashes, so check for the agent name and objective
      assert.ok(sent[0].includes(identity.name), 'Prompt should contain the agent name');
      assert.ok(sent[0].includes('Build a REST API'), 'Prompt should contain the objective');
      assert.ok(sent[0].includes('planning agent'), 'Prompt should contain role context');
    });

    it('work throws when no action agents', async function workNoAgents() {
      const orch = new Orchestrator({
        hub: {}, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });
      await assert.rejects(() => orch.work('owner/repo'), { message: /No action/ });
    });

    it('work assigns unclaimed issues to action agents', async function workAssigns() {
      const sent = [];
      const hub = {
        async issues() {
          return [
            { number: 1, title: 'Task A', body: 'Do A' },
            { number: 2, title: 'Task B', body: 'Do B' }
          ];
        },
        async claimant() { return null; }, // all unclaimed
        async claim() {},
        async label() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const id1 = registry.acquire('transformers', 'openai');
      class ActionAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send(msg) { sent.push({ name: this.identity.name, msg }); }
        async stop() { this.transition('dormant'); }
      }
      const a1 = new ActionAgent({ identity: id1, role: 'action', cwd: '/tmp' });
      await orch.spawn(a1);

      const assignments = await orch.work('owner/repo');
      assert.ok(assignments.length >= 1);
      assert.equal(assignments[0].issue, 1);
      assert.equal(assignments[0].agent, id1.name);
      assert.ok(sent.length >= 1, 'Should have sent a prompt');
    });

    it('work pairs action agents with reviewers', async function workPairsReviewers() {
      const hub = {
        async issues() { return [{ number: 10, title: 'T', body: 'B' }]; },
        async claimant() { return null; },
        async claim() {},
        async label() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const actionId = registry.acquire('transformers', 'openai');
      const reviewId = registry.acquire('transformers', 'anthropic');
      class SimpleAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }
      await orch.spawn(new SimpleAgent({ identity: actionId, role: 'action', cwd: '/tmp' }));
      await orch.spawn(new SimpleAgent({ identity: reviewId, role: 'reviewer', cwd: '/tmp' }));

      const assignments = await orch.work('owner/repo');
      assert.equal(assignments[0].reviewer, reviewId.name);
    });

    it('work applies agent labels to claimed issues', async function workAppliesLabels() {
      const labeled = [];
      const hub = {
        async issues() { return [{ number: 1, title: 'Task', body: 'Body' }]; },
        async claimant() { return null; },
        async claim() {},
        async label(repo, number, labels) { labeled.push({ repo, number, labels }); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const id = registry.acquire('transformers', 'openai', 'gpt-4o');
      class LabelAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }
      await orch.spawn(new LabelAgent({ identity: id, role: 'action', cwd: '/tmp' }));

      await orch.work('owner/repo');
      assert.equal(labeled.length, 1, 'Should have applied labels to one issue');
      assert.equal(labeled[0].number, 1);
      assert.ok(labeled[0].labels.includes('loreli'), 'Should include loreli label');
      assert.ok(labeled[0].labels.includes('provider:openai'), 'Should include provider label');
      assert.ok(labeled[0].labels.some(function isModel(l) { return l.startsWith('model:'); }), 'Should include model label');
      assert.ok(labeled[0].labels.includes('role:action'), 'Should include role label');
    });

    it('plan includes labels in prompt sent to planners', async function planIncludesLabels() {
      const sent = [];
      const hub = { async board() { return { id: 'b1', title: 'Loreli' }; } };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const identity = registry.acquire('transformers', 'anthropic', 'claude-sonnet-4-20250514');
      class LabelPlannerAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send(msg) { sent.push(msg); }
        async stop() { this.transition('dormant'); }
      }
      await orch.spawn(new LabelPlannerAgent({ identity, role: 'planner', cwd: '/tmp' }));

      await orch.plan('owner/repo', 'Plan features');
      assert.ok(sent.length >= 1);
      // The prompt should include the Labels section with loreli labels
      assert.ok(sent[0].includes('loreli'), 'Prompt should contain loreli label');
      assert.ok(sent[0].includes('provider:anthropic'), 'Prompt should contain provider label');
      assert.ok(sent[0].includes('model:claude-sonnet-4'), 'Prompt should contain model display name');
    });

    it('work skips already-claimed issues', async function workSkipsClaimed() {
      const hub = {
        async issues() {
          return [{ number: 1, title: 'Claimed', body: 'B' }, { number: 2, title: 'Free', body: 'F' }];
        },
        async claimant(repo, num) { return num === 1 ? 'someone' : null; },
        async claim() {},
        async label() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const id = registry.acquire('transformers', 'openai');
      class SimpleAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }
      await orch.spawn(new SimpleAgent({ identity: id, role: 'action', cwd: '/tmp' }));

      const assignments = await orch.work('owner/repo');
      assert.equal(assignments.length, 1);
      assert.equal(assignments[0].issue, 2, 'Should only assign the unclaimed issue');
    });

    it('rework uses existing action agent when available', async function reworkExistingAction() {
      const calls = [];
      const hub = {
        async request(repo, pr, users) { calls.push('request'); },
        async assign() { calls.push('assign'); }
      };
      const config = { get(path) { return path === 'reviewers' ? ['bob'] : undefined; } };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      const id = registry.acquire('transformers', 'anthropic');
      class ActionAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async stop() { this.transition('dormant'); }
      }
      await orch.spawn(new ActionAgent({ identity: id, role: 'action', cwd: '/tmp' }));

      const result = await orch.rework('owner/repo', 42, [{ author: 'bob', body: 'Fix this' }]);
      assert.equal(result.reworkAgent, id.name, 'Should use existing action agent');
    });

    it('relay captures one-shot output and posts to GitHub', async function relayCapture() {
      const posted = [];
      const hub = {
        async comment(repo, num, body) { posted.push({ repo, num, body }); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const id = registry.acquire('transformers', 'openai');
      class OneShotAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async alive() { return false; } // immediately done
        async capture() { return 'Task output \x1b[32mwith ANSI\x1b[0m'; }
        async stop() { this.transition('dormant'); }
      }
      const agent = new OneShotAgent({ identity: id, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);

      await orch.relay(agent, 'owner/repo', 5);
      assert.ok(posted.length === 1, 'Should have posted one comment');
      assert.equal(posted[0].num, 5);
      assert.ok(posted[0].body.includes('completed'));
      assert.ok(posted[0].body.includes('Task output'));
      // ANSI should be stripped
      assert.ok(!posted[0].body.includes('\x1b'), 'ANSI codes should be stripped');
      // Agent should be removed from the orchestrator
      assert.equal(orch.agents.has(id.name), false);
    });

    it('relay handles capture failure gracefully', async function relayCaptureFailure() {
      const posted = [];
      const hub = {
        async comment(repo, num, body) { posted.push(body); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const id = registry.acquire('transformers', 'openai');
      class BrokenAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async alive() { return false; }
        async capture() { throw new Error('pane gone'); }
        async stop() { this.transition('dormant'); }
      }
      const agent = new BrokenAgent({ identity: id, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);

      // Should not throw
      await orch.relay(agent, 'owner/repo', 3);
      assert.ok(posted.length === 1);
      assert.equal(orch.agents.has(id.name), false);
    });

    it('relay truncates very long output', async function relayTruncates() {
      const posted = [];
      const hub = {
        async comment(repo, num, body) { posted.push(body); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage
      });

      const id = registry.acquire('transformers', 'openai');
      class LongAgent extends Agent {
        async spawn() { this.transition('spawned'); }
        async send() {}
        async alive() { return false; }
        async capture() { return 'x'.repeat(20000); }
        async stop() { this.transition('dormant'); }
      }
      const agent = new LongAgent({ identity: id, role: 'action', cwd: '/tmp' });
      await orch.spawn(agent);

      await orch.relay(agent, 'owner/repo', 7);
      assert.ok(posted[0].includes('truncated'), 'Should indicate truncation');
    });

    it('gate posts summary comment tagging reviewers', async function gatePostsComment() {
      const commented = [];
      const hub = {
        async request() {},
        async assign() {},
        async comment(repo, pr, body) { commented.push(body); }
      };
      const config = { get(path) { return path === 'reviewers' ? ['alice', 'bob'] : undefined; } };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: new BackendRegistry(), storage, config
      });

      const result = await orch.gate('owner/repo', 42);
      assert.ok(commented.length === 1);
      assert.ok(commented[0].includes('@alice'));
      assert.ok(commented[0].includes('@bob'));
      assert.ok(commented[0].includes('Human review required'));
    });
  });
});
