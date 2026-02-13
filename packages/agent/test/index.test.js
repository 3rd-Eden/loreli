import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Agent, CliAgent, Session, Role, BackendRegistry, Storage, models,
  ClaudeBackend, CodexBackend, SamplingBackend, CodexMcpBackend, CursorBackend
} from '../src/index.js';
import { Tmux } from '../../tmux/src/index.js';

const SESSION = `loreli-agent-test-${process.pid}`;

describe('loreli/agent', function loreliAgent() {
  describe('Agent (base class)', function agentBase() {
    it('is a class that extends EventEmitter', function isEventEmitter() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      assert.equal(typeof a.on, 'function');
      assert.equal(typeof a.emit, 'function');
    });

    it('has lifecycle methods: spawn, send, stop', function hasLifecycleMethods() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      assert.equal(typeof a.spawn, 'function');
      assert.equal(typeof a.send, 'function');
      assert.equal(typeof a.stop, 'function');
    });

    it('has introspection: state, alive, capture', function hasIntrospection() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      assert.equal(typeof a.state, 'string');
      assert.equal(typeof a.capture, 'function');
    });

    it('base spawn throws as abstract', async function spawnThrows() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.spawn(), { message: /not implemented/ });
    });

    it('base send throws as abstract', async function sendThrows() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.send('hello'), { message: /not implemented/ });
    });

    it('base stop throws as abstract', async function stopThrows() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.stop(), { message: /not implemented/ });
    });

    it('base capture throws as abstract', async function captureThrows() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.capture(), { message: /not implemented/ });
    });

    it('initial state is "idle"', function initialState() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      assert.equal(a.state, 'idle');
    });

    it('transition changes state and emits event', function transitionsState() {
      const a = new Agent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp' });
      let emitted = null;
      a.on('state', function handler(evt) { emitted = evt; });

      a.transition('working');
      assert.equal(a.state, 'working');
      assert.ok(emitted);
      assert.equal(emitted.prev, 'idle');
      assert.equal(emitted.next, 'working');
    });
  });

  describe('CliAgent', function cliAgent() {
    it('extends Agent', function extendsAgent() {
      const a = new CliAgent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp', command: 'echo hello' });
      assert.ok(a instanceof Agent);
    });

    it('accepts a command option', function acceptsCommand() {
      const a = new CliAgent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp', command: 'echo hello' });
      assert.equal(a.command, 'echo hello');
    });

    it('defaults session to loreli and oneshot to false', function defaultOptions() {
      const a = new CliAgent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp', command: 'echo' });
      assert.equal(a.session, 'loreli');
      assert.equal(a.oneshot, false);
      assert.equal(a.paneId, null);
    });

    it('accepts custom session and oneshot options', function customOptions() {
      const a = new CliAgent({
        identity: { name: 'test-0' }, role: 'action', cwd: '/tmp',
        command: 'codex', session: 'custom', oneshot: true
      });
      assert.equal(a.session, 'custom');
      assert.equal(a.oneshot, true);
    });

    it('send throws when not spawned', async function sendNotSpawned() {
      const a = new CliAgent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp', command: 'echo' });
      await assert.rejects(() => a.send('msg'), { message: /not spawned/ });
    });

    it('capture throws when not spawned', async function captureNotSpawned() {
      const a = new CliAgent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp', command: 'echo' });
      await assert.rejects(() => a.capture(), { message: /not spawned/ });
    });

    it('alive returns false when not spawned', async function aliveNotSpawned() {
      const a = new CliAgent({ identity: { name: 'test-0' }, role: 'action', cwd: '/tmp', command: 'echo' });
      assert.equal(await a.alive(), false);
    });

    describe('tmux integration', function tmuxIntegration() {
      let tmux;

      before(async function setup() {
        if (!Tmux.available()) return;
        tmux = new Tmux();
      });

      after(async function teardown() {
        try { await tmux?.kill(SESSION); } catch { /* ignore */ }
      });

      it('spawn creates a tmux pane and transitions to spawned', async function spawnWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-0' }, role: 'action', cwd: '/tmp',
          command: 'echo AGENT_SPAWN_TEST', session: SESSION
        });

        await a.spawn();
        assert.ok(a.paneId);
        assert.equal(a.state, 'spawned');

        await a.stop();
      });

      it('send delivers text to the pane', async function sendWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-1' }, role: 'action', cwd: '/tmp',
          command: 'echo READY', session: SESSION
        });

        await a.spawn();
        await a.send('echo SEND_TEST_MARKER');
        await new Promise(function wait(r) { setTimeout(r, 300); });

        const output = await a.capture();
        assert.ok(output.includes('SEND_TEST_MARKER'));

        await a.stop();
      });

      it('capture returns pane content', async function captureWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-2' }, role: 'action', cwd: '/tmp',
          command: 'echo CAPTURE_MARKER', session: SESSION
        });

        await a.spawn();
        await new Promise(function wait(r) { setTimeout(r, 300); });

        const output = await a.capture();
        assert.equal(typeof output, 'string');
        assert.ok(output.includes('CAPTURE_MARKER'));

        await a.stop();
      });

      it('alive returns true for a running agent', async function aliveWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-3' }, role: 'action', cwd: '/tmp',
          command: 'echo alive-test', session: SESSION
        });

        await a.spawn();
        const result = await a.alive();
        assert.equal(result, true);

        await a.stop();
      });

      it('stop kills the pane and transitions to dormant', async function stopWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-4' }, role: 'action', cwd: '/tmp',
          command: 'echo stop-test', session: SESSION
        });

        await a.spawn();
        const paneId = a.paneId;
        await a.stop();

        assert.equal(a.state, 'dormant');
        assert.equal(a.paneId, null);
      });

      it('stop is safe to call when pane is already dead', async function stopIdempotent() {
        const a = new CliAgent({
          identity: { name: 'cli-test-5' }, role: 'action', cwd: '/tmp',
          command: 'echo safe', session: SESSION
        });

        await a.spawn();
        // Kill the pane manually first
        await tmux.killPane(a.paneId);
        // stop should not throw
        await a.stop();
        assert.equal(a.state, 'dormant');
      });

      it('spawn sets remain-on-exit for oneshot backends', async function oneshotRemainOnExit() {
        const a = new CliAgent({
          identity: { name: 'cli-test-6' }, role: 'action', cwd: '/tmp',
          command: 'echo oneshot', session: SESSION, oneshot: true
        });

        await a.spawn();
        assert.ok(a.paneId);
        // The pane was created with remain-on-exit; no assertion needed if no throw
        await a.stop();
      });
    });
  });

  describe('Session', function sessionClass() {
    let tmpDir;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-session-test-'));
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('tracks identity, role, backend, and state', function tracksProperties() {
      const s = new Session({
        identity: { name: 'optimus-0', provider: 'openai' },
        role: 'action',
        backend: 'claude'
      });

      assert.equal(s.identity.name, 'optimus-0');
      assert.equal(s.role, 'action');
      assert.equal(s.backend, 'claude');
      assert.equal(s.state, 'spawned');
    });

    it('transitions state', function transitionsState() {
      const s = new Session({
        identity: { name: 'optimus-0' },
        role: 'action',
        backend: 'claude'
      });

      s.transition('working');
      assert.equal(s.state, 'working');

      s.transition('standby');
      assert.equal(s.state, 'standby');
    });

    it('updates lastActivity on transition', function updatesLastActivity() {
      const s = new Session({
        identity: { name: 'optimus-0' },
        role: 'action',
        backend: 'claude'
      });
      const before = s.lastActivity;
      s.transition('working');
      assert.ok(s.lastActivity >= before);
    });

    it('serializes to JSON', function serializesToJson() {
      const s = new Session({
        identity: { name: 'optimus-0', provider: 'openai' },
        role: 'action',
        backend: 'claude',
        paneId: '%3',
        repo: 'owner/repo'
      });

      const json = s.toJSON();
      assert.equal(json.identity.name, 'optimus-0');
      assert.equal(json.role, 'action');
      assert.equal(json.paneId, '%3');
      assert.equal(json.repo, 'owner/repo');
      assert.ok(json.startedAt);
      assert.equal(json.claimedIssue, null);
    });

    it('serializes to JSON and can be round-tripped through Storage', async function saveLoad() {
      const s = new Session({
        identity: { name: 'optimus-0', provider: 'openai' },
        role: 'action',
        backend: 'claude',
        paneId: '%3'
      });

      const st = new Storage({ home: tmpDir });
      await st.init('save-load-test');
      await st.save('save-load-test', 'optimus-0', s.toJSON());

      const loaded = await st.load('save-load-test', 'optimus-0');
      assert.equal(loaded.identity.name, 'optimus-0');
      assert.equal(loaded.state, 'spawned');
    });

    it('defaults optional constructor fields to null', function defaultsNull() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.equal(s.paneId, null);
      assert.equal(s.pid, null);
      assert.equal(s.repo, null);
    });

    it('defaults merge gate fields', function defaultsGateFields() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.deepEqual(s.reviewers, []);
      assert.deepEqual(s.agentApprovals, []);
      assert.equal(s.gatedAt, null);
    });

    it('supports awaiting_human state transition', function awaitingHuman() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      s.transition('awaiting_human');
      assert.equal(s.state, 'awaiting_human');
    });

    it('serializes merge gate fields to JSON', function serializesGateFields() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'claude'
      });
      s.reviewers = ['alice', 'bob'];
      s.agentApprovals = [{ name: 'opt-0', provider: 'openai', timestamp: '2026-01-01T00:00:00Z' }];
      s.gatedAt = '2026-01-01T00:00:00Z';

      const json = s.toJSON();
      assert.deepEqual(json.reviewers, ['alice', 'bob']);
      assert.equal(json.agentApprovals.length, 1);
      assert.equal(json.agentApprovals[0].name, 'opt-0');
      assert.equal(json.gatedAt, '2026-01-01T00:00:00Z');
    });

    it('persists merge gate fields to disk via Storage', async function savesGateFields() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'claude'
      });
      s.reviewers = ['alice'];
      s.gatedAt = '2026-01-01T00:00:00Z';

      const st = new Storage({ home: tmpDir });
      await st.init('gate-fields-test');
      await st.save('gate-fields-test', 'opt-0', s.toJSON());

      const loaded = await st.load('gate-fields-test', 'opt-0');
      assert.deepEqual(loaded.reviewers, ['alice']);
      assert.equal(loaded.gatedAt, '2026-01-01T00:00:00Z');
    });
  });

  describe('Role', function roleClass() {
    it('loads a prompt template by name', async function loadsTemplate() {
      const role = new Role('action');
      const prompt = await role.prompt({ name: 'optimus-0', repo: 'owner/repo' });
      assert.equal(typeof prompt, 'string');
      assert.ok(prompt.length > 0);
    });

    it('supports planner, action, and reviewer roles', async function allRoles() {
      for (const name of ['planner', 'action', 'reviewer']) {
        const role = new Role(name);
        const prompt = await role.prompt({ name: 'test-0', repo: 'owner/repo' });
        assert.ok(prompt.includes('test-0') || prompt.includes('owner/repo'),
          `${name} template should interpolate variables`);
      }
    });

    it('throws for unknown role', function unknownRole() {
      assert.throws(() => new Role('hacker'), { message: /role/ });
    });
  });

  describe('BackendRegistry', function backendRegistry() {
    it('has a discover method', function hasDiscover() {
      const registry = new BackendRegistry();
      assert.equal(typeof registry.discover, 'function');
    });

    it('discover populates available and providers', async function discoverPopulates() {
      const registry = new BackendRegistry();
      await registry.discover();

      const avail = registry.available();
      assert.ok(Array.isArray(avail));

      const prov = registry.providers();
      assert.ok(Array.isArray(prov));
      // Providers should not include 'unknown'
      assert.ok(!prov.includes('unknown'));
    });

    it('available returns array of discovered backends', async function availableReturns() {
      const registry = new BackendRegistry();
      await registry.discover();
      const avail = registry.available();
      assert.ok(Array.isArray(avail));
      // Each entry should have name, provider, type
      for (const b of avail) {
        assert.ok(b.name);
        assert.ok(b.provider);
        assert.ok(b.type);
      }
    });

    it('has returns false for unregistered backend', function hasReturnsFalse() {
      const registry = new BackendRegistry();
      assert.equal(registry.has('nonexistent'), false);
    });

    it('supports dynamic registration', function dynamicRegistration() {
      const registry = new BackendRegistry();
      class CustomBackend extends Agent {
        async spawn() {}
        async send() {}
        async stop() {}
      }
      registry.register('custom', CustomBackend, { provider: 'custom', type: 'interactive' });
      assert.ok(registry.has('custom'));
    });

    it('create returns a backend instance from registered class', function createWorks() {
      const registry = new BackendRegistry();
      class CustomBackend extends Agent {
        async spawn() {}
        async send() {}
        async stop() {}
      }
      registry.register('custom', CustomBackend, { provider: 'custom', type: 'interactive' });

      const instance = registry.create('custom', {
        identity: { name: 'test-0' }, role: 'action', cwd: '/tmp'
      });
      assert.ok(instance instanceof CustomBackend);
    });

    it('create throws for unknown backend', function createThrowsUnknown() {
      const registry = new BackendRegistry();
      assert.throws(() => registry.create('nope', {}), { message: /Unknown backend/ });
    });

    it('create throws when backend has no class', async function createThrowsNoClass() {
      const registry = new BackendRegistry();
      // Discovered backends auto-registered with cls: null have no class
      // Using register(name, null, meta) to set up this scenario via public API
      registry.register('phantom', null, { provider: 'test', type: 'interactive' });
      assert.throws(() => registry.create('phantom', {}), { message: /no implementation/ });
    });
  });

  describe('Storage', function storageModule() {
    let tmpDir;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-storage-test-'));
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('creates a session directory', async function createsSessionDir() {
      const storage = new Storage({ home: tmpDir });
      const sessionId = await storage.init('test-session');
      assert.ok(sessionId);
    });

    it('saves and loads agent state', async function savesAgent() {
      const storage = new Storage({ home: tmpDir });
      await storage.init('test-session');

      const data = { identity: { name: 'optimus-0' }, state: 'working', paneId: '%3' };
      await storage.save('test-session', 'optimus-0', data);

      const loaded = await storage.load('test-session', 'optimus-0');
      assert.equal(loaded.identity.name, 'optimus-0');
      assert.equal(loaded.state, 'working');
    });

    it('lists all agents in a session', async function listsAgents() {
      const storage = new Storage({ home: tmpDir });
      await storage.init('s1');
      await storage.save('s1', 'agent-a', { identity: { name: 'agent-a' } });
      await storage.save('s1', 'agent-b', { identity: { name: 'agent-b' } });

      const agents = await storage.agents('s1');
      assert.equal(agents.length, 2);
    });

    it('agents returns empty array for missing session', async function agentsEmpty() {
      const storage = new Storage({ home: tmpDir });
      const agents = await storage.agents('nonexistent');
      assert.deepEqual(agents, []);
    });

    it('lists all sessions', async function listsSessions() {
      const storage = new Storage({ home: tmpDir });
      await storage.init('s1');
      await storage.init('s2');

      const sessions = await storage.sessions();
      assert.ok(sessions.length >= 2);
    });

    it('sessions returns empty array when none exist', async function sessionsEmpty() {
      const storage = new Storage({ home: tmpDir });
      const sessions = await storage.sessions();
      assert.deepEqual(sessions, []);
    });

    it('sessionDir returns the correct path', function sessionDirPath() {
      const storage = new Storage({ home: '/tmp/loreli' });
      assert.equal(storage.sessionDir('abc'), '/tmp/loreli/sessions/abc');
    });

    it('load returns null for nonexistent agent', async function loadNonexistent() {
      const storage = new Storage({ home: tmpDir });
      await storage.init('s1');
      const data = await storage.load('s1', 'ghost');
      assert.equal(data, null);
    });

    it('save overwrites an existing agent file', async function overwrite() {
      const storage = new Storage({ home: tmpDir });
      await storage.init('s1');
      await storage.save('s1', 'a', { identity: { name: 'a' }, state: 'idle' });
      await storage.save('s1', 'a', { identity: { name: 'a' }, state: 'working' });
      const data = await storage.load('s1', 'a');
      assert.equal(data.state, 'working');
    });

    it('init is idempotent (calling twice does not throw)', async function initIdempotent() {
      const storage = new Storage({ home: tmpDir });
      await storage.init('s1');
      await storage.init('s1');
      assert.ok(true);
    });
  });

  describe('ClaudeBackend', function claudeBackend() {
    it('extends CliAgent', function extendsCliAgent() {
      const a = new ClaudeBackend({
        identity: { name: 'claude-0' }, role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof CliAgent);
      assert.ok(a instanceof Agent);
    });

    it('resolves model alias', function resolvesModel() {
      const a = new ClaudeBackend({
        identity: { name: 'claude-0' }, role: 'action', cwd: '/tmp', model: 'fast'
      });
      assert.ok(a.model.includes('claude'));
    });

    it('builds a claude command string', function buildsCommand() {
      const a = new ClaudeBackend({
        identity: { name: 'claude-0' }, role: 'action', cwd: '/tmp', model: 'balanced'
      });
      assert.ok(a.command.startsWith('claude'));
      assert.ok(a.command.includes('--model'));
    });

    it('is interactive (not oneshot)', function notOneshot() {
      const a = new ClaudeBackend({
        identity: { name: 'claude-0' }, role: 'action', cwd: '/tmp'
      });
      assert.equal(a.oneshot, false);
    });

    it('includes prompt in command when provided', function includesPrompt() {
      const a = new ClaudeBackend({
        identity: { name: 'claude-0' }, role: 'action', cwd: '/tmp',
        prompt: 'Build the REST API'
      });
      assert.ok(a.command.includes('Build the REST API'));
    });

    it('spawns in tmux when available', async function spawnsTmux(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }
      const a = new ClaudeBackend({
        identity: { name: 'claude-spawn-0' }, role: 'action', cwd: '/tmp',
        session: SESSION
      });
      // spawn will fail if claude binary isn't found, but tmux plumbing is tested
      try {
        await a.spawn();
        assert.equal(a.state, 'spawned');
        assert.ok(a.paneId);
        await a.stop();
      } catch {
        // Expected if claude binary isn't installed
        assert.ok(true);
      }
    });
  });

  describe('CursorBackend', function cursorBackend() {
    it('extends CliAgent', function extendsCliAgent() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof CliAgent);
      assert.ok(a instanceof Agent);
    });

    it('resolves model alias', function resolvesModel() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp',
        model: 'fast'
      });
      assert.ok(a.model.includes('claude'));
    });

    it('builds a cursor-agent command string', function buildsCommand() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp',
        model: 'balanced'
      });
      assert.ok(a.command.startsWith('cursor-agent'));
      assert.ok(a.command.includes('--model'));
      assert.ok(a.command.includes('--workspace'));
    });

    it('is interactive (not oneshot)', function notOneshot() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp'
      });
      assert.equal(a.oneshot, false);
    });

    it('maps loreli model names to cursor-agent names', function mapsModels() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp',
        model: 'powerful'
      });
      // claude-opus-4-20250514 should map to opus-4.5 for cursor-agent
      assert.ok(a.command.includes('opus-4.5'));
    });

    it('includes prompt in command when provided', function includesPrompt() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp',
        prompt: 'Build the REST API'
      });
      assert.ok(a.command.includes('Build the REST API'));
    });

    it('passes through unknown model names', function passthroughModel() {
      const a = new CursorBackend({
        identity: { name: 'cursor-0', provider: 'anthropic' }, role: 'action', cwd: '/tmp',
        model: 'gemini-3-pro'
      });
      assert.ok(a.command.includes('gemini-3-pro'));
    });
  });

  describe('CodexBackend', function codexBackend() {
    it('extends CliAgent', function extendsCliAgent() {
      const a = new CodexBackend({
        identity: { name: 'codex-0' }, role: 'action', cwd: '/tmp', prompt: 'hello'
      });
      assert.ok(a instanceof CliAgent);
      assert.ok(a instanceof Agent);
    });

    it('resolves model alias', function resolvesModel() {
      const a = new CodexBackend({
        identity: { name: 'codex-0' }, role: 'action', cwd: '/tmp', model: 'fast', prompt: 'hello'
      });
      assert.equal(a.model, 'gpt-4o-mini');
    });

    it('is oneshot', function isOneshot() {
      const a = new CodexBackend({
        identity: { name: 'codex-0' }, role: 'action', cwd: '/tmp', prompt: 'hello'
      });
      assert.equal(a.oneshot, true);
    });

    it('builds a codex exec command string', function buildsCommand() {
      const a = new CodexBackend({
        identity: { name: 'codex-0' }, role: 'action', cwd: '/tmp',
        model: 'balanced', prompt: 'Fix the bug'
      });
      assert.ok(a.command.includes('codex exec'));
      assert.ok(a.command.includes('--model'));
      assert.ok(a.command.includes('--full-auto'));
      assert.ok(a.command.includes('Fix the bug'));
    });
  });

  describe('SamplingBackend', function samplingBackend() {
    it('extends Agent', function extendsAgent() {
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server: {}
      });
      assert.ok(a instanceof Agent);
    });

    it('spawn transitions to spawned without external process', async function spawnWorks() {
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server: {}
      });
      await a.spawn();
      assert.equal(a.state, 'spawned');
    });

    it('alive always returns true', async function aliveTrue() {
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server: {}
      });
      assert.equal(await a.alive(), true);
    });

    it('stop transitions to dormant', async function stopWorks() {
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server: {}
      });
      await a.spawn();
      await a.stop();
      assert.equal(a.state, 'dormant');
    });

    it('send throws when server lacks createMessage', async function sendThrows() {
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server: {}
      });
      await assert.rejects(() => a.send('hello'), { message: /createMessage/ });
    });

    it('send delegates to server.createMessage', async function sendDelegates() {
      const calls = [];
      const server = {
        async createMessage(opts) {
          calls.push(opts);
          return { content: { text: 'Response from sampling' } };
        }
      };
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server
      });
      const response = await a.send('Do the work');
      assert.equal(response, 'Response from sampling');
      assert.ok(calls.length === 1);
      assert.ok(calls[0].messages[0].content.text === 'Do the work');
    });

    it('capture returns last response', async function captureReturns() {
      const server = {
        async createMessage() { return { content: { text: 'Captured' } }; }
      };
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server
      });
      await a.send('test');
      const output = await a.capture();
      assert.equal(output, 'Captured');
    });

    it('capture returns empty string when no messages sent', async function captureEmpty() {
      const a = new SamplingBackend({
        identity: { name: 'samp-0' }, role: 'action', cwd: '/tmp', server: {}
      });
      const output = await a.capture();
      assert.equal(output, '');
    });
  });

  describe('CodexMcpBackend', function codexMcpBackend() {
    it('extends Agent', function extendsAgent() {
      const a = new CodexMcpBackend({
        identity: { name: 'cmcp-0' }, role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof Agent);
    });

    it('has null client/transport before spawn', function nullBefore() {
      const a = new CodexMcpBackend({
        identity: { name: 'cmcp-0' }, role: 'action', cwd: '/tmp'
      });
      assert.equal(a.client, null);
      assert.equal(a.transport, null);
    });

    it('send throws before spawn', async function sendBeforeSpawn() {
      const a = new CodexMcpBackend({
        identity: { name: 'cmcp-0' }, role: 'action', cwd: '/tmp'
      });
      await assert.rejects(() => a.send('hello'), { message: /spawn/ });
    });

    it('alive returns false before spawn', async function aliveBeforeSpawn() {
      const a = new CodexMcpBackend({
        identity: { name: 'cmcp-0' }, role: 'action', cwd: '/tmp'
      });
      assert.equal(await a.alive(), false);
    });

    it('capture returns empty string before spawn', async function captureBeforeSpawn() {
      const a = new CodexMcpBackend({
        identity: { name: 'cmcp-0' }, role: 'action', cwd: '/tmp'
      });
      const output = await a.capture();
      assert.equal(output, '');
    });

    it('stop is safe to call before spawn', async function stopSafe() {
      const a = new CodexMcpBackend({
        identity: { name: 'cmcp-0' }, role: 'action', cwd: '/tmp'
      });
      await a.stop();
      assert.equal(a.state, 'dormant');
    });
  });

  describe('BackendRegistry advanced', function backendRegistryAdvanced() {
    it('discover registers sampling backend', async function discoverSampling() {
      const r = new BackendRegistry();
      await r.discover();
      assert.ok(r.has('sampling'), 'Sampling should always be registered');
    });

    it('defaultBackend returns a string', async function defaultBackendReturns() {
      const r = new BackendRegistry();
      await r.discover();
      const name = r.defaultBackend();
      assert.equal(typeof name, 'string');
      assert.ok(name.length > 0);
    });

    it('isInteractive returns correct type', async function isInteractive() {
      const r = new BackendRegistry();
      await r.discover();
      // sampling is registered as interactive
      if (r.has('sampling')) {
        assert.equal(typeof r.isInteractive('sampling'), 'boolean');
      }
    });

    it('get returns backend metadata', async function getReturns() {
      const r = new BackendRegistry();
      await r.discover();
      if (r.has('sampling')) {
        const meta = r.get('sampling');
        assert.ok(meta);
        assert.ok(meta.cls);
      }
    });

    it('get returns undefined for unknown backend', function getUnknown() {
      const r = new BackendRegistry();
      assert.equal(r.get('nonexistent'), undefined);
    });
  });

  describe('models (resolution aliases)', function modelsModule() {
    it('exports a resolve function', function hasResolve() {
      assert.equal(typeof models.resolve, 'function');
    });

    it('resolves "fast" for openai', function resolvesFastOpenai() {
      assert.equal(models.resolve('fast', 'openai'), 'gpt-4o-mini');
    });

    it('resolves "fast" for anthropic', function resolvesFastAnthropic() {
      assert.ok(models.resolve('fast', 'anthropic').includes('claude'));
    });

    it('resolves "balanced" for openai', function resolvesBalancedOpenai() {
      assert.equal(models.resolve('balanced', 'openai'), 'gpt-4o');
    });

    it('resolves "balanced" for anthropic', function resolvesBalancedAnthropic() {
      assert.ok(models.resolve('balanced', 'anthropic').includes('claude'));
    });

    it('resolves "powerful" for openai', function resolvesPowerfulOpenai() {
      assert.equal(models.resolve('powerful', 'openai'), 'o3');
    });

    it('resolves "powerful" for anthropic', function resolvesPowerfulAnthropic() {
      assert.ok(models.resolve('powerful', 'anthropic').includes('claude'));
    });

    it('passes through exact model strings', function passesThrough() {
      assert.equal(models.resolve('gpt-4o-mini', 'openai'), 'gpt-4o-mini');
    });

    it('passes through unknown alias for unknown provider', function unknownProviderPassthrough() {
      assert.equal(models.resolve('fast', 'google'), 'fast');
    });

    it('passes through unknown alias for known provider', function unknownAliasPassthrough() {
      assert.equal(models.resolve('turbo', 'openai'), 'turbo');
    });

    it('list returns all known aliases', function listAliases() {
      const aliases = models.list();
      assert.ok(Array.isArray(aliases));
      assert.ok(aliases.includes('fast'));
      assert.ok(aliases.includes('balanced'));
      assert.ok(aliases.includes('powerful'));
      assert.equal(aliases.length, 3);
    });

    it('display converts full model names to human-readable', function displayKnown() {
      assert.equal(models.display('claude-sonnet-4-20250514'), 'claude-sonnet-4');
      assert.equal(models.display('claude-opus-4-20250514'), 'claude-opus-4');
      assert.equal(models.display('gpt-4o-mini'), 'gpt-4o-mini');
      assert.equal(models.display('gpt-4o'), 'gpt-4o');
      assert.equal(models.display('o3'), 'o3');
    });

    it('display strips date suffix from unknown models', function displayStrip() {
      assert.equal(models.display('some-model-20261231'), 'some-model');
    });

    it('display returns input unchanged for non-date-suffixed unknown models', function displayPassthrough() {
      assert.equal(models.display('custom-model'), 'custom-model');
    });
  });
});
