import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Agent, CliAgent, Session, STATES, TRANSITIONS, BackendRegistry, Factory, models, output,
  ClaudeBackend, CodexBackend, CursorBackend
} from '../src/index.js';
import { Storage } from 'loreli/session';
import { Identity, Registry } from 'loreli/identity';
import { Config } from 'loreli/config';
import { Tmux } from 'loreli/tmux';
const SESSION = `loreli-agent-test-${process.pid}`;

/**
 * Create a real Identity instance for testing.
 *
 * @param {string} [name='test'] - Character name.
 * @param {number} [instance=0] - Instance number.
 * @returns {Identity} A real Identity object.
 */
function identity(name = 'test', instance = 0) {
  return new Identity({
    name,
    instance,
    faction: 'autobots',
    provider: 'openai',
    model: 'gpt-5.3-codex',
    theme: 'transformers'
  });
}

/**
 * Discover real backends or skip when none are installed.
 *
 * @param {object} t - Node test context.
 * @returns {Promise<BackendRegistry|null>} Discovered registry or null when skipped.
 */
async function discoverOrSkip(t) {
  const registry = new BackendRegistry();
  await registry.discover();
  if (registry.available().length) return registry;
  t.skip('No CLI backends available (install claude, codex, or cursor-agent)');
  return null;
}

describe('loreli/agent', function loreliAgent() {
  describe('Agent (base class)', function agentBase() {
    it('is a class that extends EventEmitter', function isEventEmitter() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      assert.equal(typeof a.on, 'function');
      assert.equal(typeof a.emit, 'function');
    });

    it('has lifecycle methods: spawn, send, stop', function hasLifecycleMethods() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      assert.equal(typeof a.spawn, 'function');
      assert.equal(typeof a.send, 'function');
      assert.equal(typeof a.stop, 'function');
    });

    it('has introspection: state, alive, capture', function hasIntrospection() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      assert.equal(typeof a.state, 'string');
      assert.equal(typeof a.capture, 'function');
    });

    it('base spawn throws as abstract', async function spawnThrows() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.spawn(), { message: /not implemented/ });
    });

    it('base send throws as abstract', async function sendThrows() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.send('hello'), { message: /not implemented/ });
    });

    it('base stop throws as abstract', async function stopThrows() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.stop(), { message: /not implemented/ });
    });

    it('base capture throws as abstract', async function captureThrows() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      await assert.rejects(() => a.capture(), { message: /not implemented/ });
    });

    it('initial state is "idle"', function initialState() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      assert.equal(a.state, 'idle');
    });

    it('transition changes state and emits event', function transitionsState() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      let emitted = null;
      a.on('state', function handler(evt) { emitted = evt; });

      a.transition('spawned');
      assert.equal(a.state, 'spawned');
      assert.ok(emitted);
      assert.equal(emitted.prev, 'idle');
      assert.equal(emitted.next, 'spawned');
    });

    it('rejects invalid transitions', function rejectsInvalid() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      // idle -> working is not allowed (must go through spawned first)
      assert.throws(() => a.transition('working'), { message: /Invalid agent transition/ });
    });

    it('rejects transitions from terminal state (dormant)', function rejectsDormant() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      a.transition('dormant');
      assert.throws(() => a.transition('working'), { message: /Invalid agent transition/ });
    });

    it('allows full lifecycle: idle -> spawned -> working -> dormant', function fullLifecycle() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      a.transition('spawned');
      a.transition('working');
      a.transition('dormant');
      assert.equal(a.state, 'dormant');
    });

    it('canTransition returns true for valid transitions', function canTransitionTrue() {
      const a = new Agent({ identity: identity(), role: 'action', cwd: '/tmp' });
      assert.ok(a.canTransition('spawned'));
      assert.ok(a.canTransition('dormant'));
      assert.ok(!a.canTransition('working'));
    });
  });

  describe('CliAgent', function cliAgent() {
    it('extends Agent', function extendsAgent() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo hello' });
      assert.ok(a instanceof Agent);
    });

    it('accepts a command option', function acceptsCommand() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo hello' });
      assert.equal(a.command, 'echo hello');
    });

    it('defaults session to loreli and paneId to null', function defaultOptions() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo' });
      assert.equal(a.session, 'loreli');
      assert.equal(a.paneId, null);
    });

    it('accepts custom session option', function customSession() {
      const a = new CliAgent({
        identity: identity(), role: 'action', cwd: '/tmp',
        command: 'codex', session: 'custom'
      });
      assert.equal(a.session, 'custom');
    });

    it('send throws when not spawned', async function sendNotSpawned() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo' });
      await assert.rejects(() => a.send('msg'), { message: /not spawned/ });
    });

    it('capture throws when not spawned', async function captureNotSpawned() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo' });
      await assert.rejects(() => a.capture(), { message: /not spawned/ });
    });

    it('alive returns false when not spawned', async function aliveNotSpawned() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo' });
      assert.equal(await a.alive(), false);
    });

    describe('tmux integration', function tmuxIntegration() {
      let tmux;

      /**
       * Skip tmux integration tests when tmux is unavailable.
       *
       * @param {object} t - Test context with skip().
       * @returns {Promise<void>}
       */
      async function setupTmux(t) {
        if (!Tmux.available()) {
          t.skip('tmux not available');
          return;
        }
        tmux = new Tmux();
      }

      before(setupTmux);

      after(async function teardown() {
        try { await tmux?.kill(SESSION); } catch { /* ignore */ }
      });

      it('spawn creates a tmux pane and transitions to spawned', async function spawnWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-0' }, role: 'action', cwd: '/tmp',
          command: 'sleep 60', session: SESSION
        });

        await a.spawn();
        assert.ok(a.paneId);
        assert.equal(a.state, 'spawned');

        await a.stop();
      });

      it('spawn does not create .sh launcher scripts in cwd', async function noLauncherScripts() {
        const cwd = await mkdtemp(join(tmpdir(), 'loreli-no-sh-'));
        try {
          const a = new CliAgent({
            identity: { name: 'cli-test-nosh' }, role: 'action', cwd,
            command: 'sleep 5', session: SESSION
          });
          await a.spawn();

          const files = await readdir(cwd);
          const scripts = files.filter(function isSh(f) { return f.endsWith('.sh'); });
          assert.equal(scripts.length, 0, 'should not create any .sh files');

          await a.stop();
        } finally {
          await rm(cwd, { recursive: true, force: true });
        }
      });

      it('send delivers text to the pane', async function sendWorks() {
        // Use bash -i so the pane stays alive to receive send-keys input.
        // Plain `echo` exits before send() can interact under launcher scripts.
        const a = new CliAgent({
          identity: { name: 'cli-test-1' }, role: 'action', cwd: '/tmp',
          command: 'bash', session: SESSION
        });

        await a.spawn();
        await new Promise(function wait(r) { setTimeout(r, 500); });
        await a.send('echo SEND_TEST_MARKER');
        await new Promise(function wait(r) { setTimeout(r, 500); });

        const output = await a.capture();
        assert.ok(output.includes('SEND_TEST_MARKER'));

        await a.stop();
      });

      it('capture returns pane content', async function captureWorks() {
        // printf + sleep keeps the pane alive long enough for capture.
        const a = new CliAgent({
          identity: { name: 'cli-test-2' }, role: 'action', cwd: '/tmp',
          command: 'sh -c "echo CAPTURE_MARKER && sleep 10"', session: SESSION
        });

        await a.spawn();
        await new Promise(function wait(r) { setTimeout(r, 1000); });

        const output = await a.capture();
        assert.equal(typeof output, 'string');
        assert.ok(output.includes('CAPTURE_MARKER'));

        await a.stop();
      });

      it('alive returns true for a running agent', async function aliveWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-3' }, role: 'action', cwd: '/tmp',
          command: 'sleep 60', session: SESSION
        });

        await a.spawn();
        const result = await a.alive();
        assert.equal(result, true);

        await a.stop();
      });

      it('stop kills the pane and transitions to dormant', async function stopWorks() {
        const a = new CliAgent({
          identity: { name: 'cli-test-4' }, role: 'action', cwd: '/tmp',
          command: 'sleep 60', session: SESSION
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
          command: 'sleep 60', session: SESSION
        });

        await a.spawn();
        // Kill the pane manually to simulate a crashed process
        await tmux.killPane(a.paneId);
        // stop should not throw even though the pane is gone
        await a.stop();
        assert.equal(a.state, 'dormant');
      });

      it('spawn sets remain-on-exit for interactive backends', async function interactiveRemainOnExit() {
        const a = new CliAgent({
          identity: { name: 'cli-test-remain' }, role: 'action', cwd: '/tmp',
          command: 'sleep 300', session: SESSION
        });

        await a.spawn();
        assert.ok(a.paneId);
        await a.stop();
      });

      it('interactive agent pane survives process exit for capture', async function interactivePaneSurvivesExit() {
        const a = new CliAgent({
          identity: { name: 'cli-test-survive' }, role: 'action', cwd: '/tmp',
          command: '/bin/sh', session: SESSION
        });

        await a.spawn();
        const paneId = a.paneId;

        // Exit the shell to kill the process
        await tmux.keys(paneId, 'e', 'x', 'i', 't', 'Enter');
        await new Promise(function wait(r) { setTimeout(r, 800); });

        // Pane process should be dead
        const alive = await tmux.alive(paneId);
        assert.equal(alive, false, 'process should be dead after exit');

        // But capture should still work because remain-on-exit is set
        const output = await tmux.capture(paneId);
        assert.ok(output.length > 0, 'should be able to capture output from dead pane');

        await a.stop();
      });

      it('_launch sets remain-on-exit so dead panes are capturable', async function launchSetsRemainOnExit(t) {
        if (!Tmux.available()) { t.skip('tmux not available'); return; }

        // Subclass that overrides spawn() without manually calling
        // tmux.set('remain-on-exit', 'on') — simulates what all three
        // backends (cursor, claude, codex) currently do.
        class BareSpawnAgent extends CliAgent {
          async spawn() {
            const cmd = this._shell(`exec ${this.command}`);
            this.paneId = await this._launch(cmd);
            this.transition('spawned');
          }
        }

        const a = new BareSpawnAgent({
          identity: { name: 'launch-roi-test' }, role: 'action', cwd: '/tmp',
          command: '/bin/sh', session: SESSION
        });

        await a.spawn();
        const paneId = a.paneId;

        // Kill the process by sending exit
        await tmux.keys(paneId, 'e', 'x', 'i', 't', 'Enter');
        await new Promise(function wait(r) { setTimeout(r, 800); });

        // Process should be dead
        const alive = await tmux.alive(paneId);
        assert.equal(alive, false, 'process should be dead after exit');

        // Pane should still be capturable because _launch() sets remain-on-exit
        const output = await tmux.capture(paneId);
        assert.ok(output.length > 0,
          '_launch() must set remain-on-exit so backend subclasses that override spawn() still preserve pane output for diagnosis');

        await a.stop();
      });

      it('stop is idempotent when agent is already dormant', async function stopDormantIdempotent() {
        const a = new CliAgent({
          identity: { name: 'cli-test-stop-dormant' }, role: 'action', cwd: '/tmp',
          command: 'sleep 60', session: SESSION
        });

        await a.spawn();
        await a.stop();
        assert.equal(a.state, 'dormant');

        // Calling stop() again on a dormant agent must not throw.
        // This is the path hit when orchestrator.kill() calls stop()
        // on an agent that went dormant via relay().
        await a.stop();
        assert.equal(a.state, 'dormant');
      });

      it('send transitions agent to working state', async function sendTransitionsWorking() {
        const a = new CliAgent({
          identity: { name: 'cli-test-send-working' }, role: 'action', cwd: '/tmp',
          command: 'bash', session: SESSION
        });

        await a.spawn();
        assert.equal(a.state, 'spawned');

        await a.send('echo hello');
        assert.equal(a.state, 'working',
          'send() should transition from spawned to working');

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

    it('defaults HITL fields', function defaultsHitlFields() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.deepEqual(s.reviewers, []);
      assert.deepEqual(s.agentApprovals, []);
      assert.equal(s.hitlAt, null);
    });

    it('defaults task to null', function defaultsTask() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.equal(s.task, null);
    });

    it('serializes task field in toJSON', function serializesTask() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner',
        backend: 'claude'
      });
      s.task = { type: 'review_discussion', discussion: 42, discussionId: 'D_abc123' };

      const json = s.toJSON();
      assert.deepEqual(json.task, { type: 'review_discussion', discussion: 42, discussionId: 'D_abc123' });
    });

    it('round-trips task through JSON.parse(JSON.stringify())', function roundTripsTask() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'codex'
      });
      s.task = { type: 'review_pr', pr: 99 };

      const roundTripped = JSON.parse(JSON.stringify(s.toJSON()));
      assert.deepEqual(roundTripped.task, { type: 'review_pr', pr: 99 });
    });

    it('persists task to null in toJSON when unset', function taskNullInJson() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      const json = s.toJSON();
      assert.equal(json.task, null);
    });

    it('persists task field to disk via Storage', async function savesTask() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner',
        backend: 'claude'
      });
      s.task = { type: 'revise_discussion', discussion: 7, discussionId: 'D_xyz' };

      const st = new Storage({ home: tmpDir });
      await st.init('task-test');
      await st.save('task-test', 'opt-0', s.toJSON());

      const loaded = await st.load('task-test', 'opt-0');
      assert.deepEqual(loaded.task, { type: 'revise_discussion', discussion: 7, discussionId: 'D_xyz' });
    });

    it('supports awaiting_hitl state transition via working', function awaitingHitl() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      s.transition('working');
      s.transition('awaiting_hitl');
      assert.equal(s.state, 'awaiting_hitl');
    });

    it('rejects invalid state names', function rejectsInvalidState() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.throws(() => s.transition('exploding'), { message: /Invalid state/ });
    });

    it('rejects backwards transition from dormant', function rejectsDormant() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      s.transition('dormant');
      assert.throws(() => s.transition('working'), { message: /Invalid transition/ });
    });

    it('canTransition returns true for valid transitions', function canTransitionValid() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.ok(s.canTransition('working'));
      assert.ok(s.canTransition('dormant'));
    });

    it('canTransition returns false for invalid transitions', function canTransitionInvalid() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      s.transition('dormant');
      assert.ok(!s.canTransition('working'));
      assert.ok(!s.canTransition('spawned'));
    });

    it('allows full lifecycle: spawned -> working -> reviewing -> dormant', function fullLifecycle() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      s.transition('working');
      s.transition('reviewing');
      s.transition('dormant');
      assert.equal(s.state, 'dormant');
    });

    it('allows HITL path: spawned -> working -> awaiting_hitl -> working -> dormant', function hitlPath() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      s.transition('working');
      s.transition('awaiting_hitl');
      s.transition('working');
      s.transition('dormant');
      assert.equal(s.state, 'dormant');
    });

    it('serializes HITL fields to JSON', function serializesHitlFields() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'claude'
      });
      s.reviewers = ['alice', 'bob'];
      s.agentApprovals = [{ name: 'opt-0', provider: 'openai', timestamp: '2026-01-01T00:00:00Z' }];
      s.hitlAt = '2026-01-01T00:00:00Z';

      const json = s.toJSON();
      assert.deepEqual(json.reviewers, ['alice', 'bob']);
      assert.equal(json.agentApprovals.length, 1);
      assert.equal(json.agentApprovals[0].name, 'opt-0');
      assert.equal(json.hitlAt, '2026-01-01T00:00:00Z');
    });

    it('defaults usage field to zero counters', function defaultsUsage() {
      const s = new Session({ identity: { name: 'x' }, role: 'action', backend: 'claude' });
      assert.deepEqual(s.usage, { input: 0, output: 0, model: null });
    });

    it('serializes usage field in toJSON', function serializesUsage() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'codex'
      });
      s.usage = { input: 5000, output: 1200, model: 'gpt-5.1-codex' };

      const json = s.toJSON();
      assert.deepEqual(json.usage, { input: 5000, output: 1200, model: 'gpt-5.1-codex' });
    });

    it('persists usage field to disk via Storage', async function savesUsage() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'codex'
      });
      s.usage = { input: 3000, output: 800, model: 'gpt-5' };

      const st = new Storage({ home: tmpDir });
      await st.init('usage-test');
      await st.save('usage-test', 'opt-0', s.toJSON());

      const loaded = await st.load('usage-test', 'opt-0');
      assert.deepEqual(loaded.usage, { input: 3000, output: 800, model: 'gpt-5' });
    });

    it('persists HITL fields to disk via Storage', async function savesHitlFields() {
      const s = new Session({
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        backend: 'claude'
      });
      s.reviewers = ['alice'];
      s.hitlAt = '2026-01-01T00:00:00Z';

      const st = new Storage({ home: tmpDir });
      await st.init('hitl-fields-test');
      await st.save('hitl-fields-test', 'opt-0', s.toJSON());

      const loaded = await st.load('hitl-fields-test', 'opt-0');
      assert.deepEqual(loaded.reviewers, ['alice']);
      assert.equal(loaded.hitlAt, '2026-01-01T00:00:00Z');
    });
  });

  // Role class and prompt contract tests removed — Role is deleted,
  // prompt rendering now lives in each workflow package.
  // See packages/{planner,action,review}/test/index.test.js.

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
      // Providers should not include 'unknown' or raw 'multi'
      assert.ok(!prov.includes('unknown'));
      assert.ok(!prov.includes('multi'), 'multi should be expanded to cursor-openai/cursor-anthropic');
    });

    it('available returns array of discovered backends', async function availableReturns() {
      const registry = new BackendRegistry();
      await registry.discover();
      const avail = registry.available();
      assert.ok(Array.isArray(avail));
      for (const b of avail) {
        assert.ok(b.name);
        assert.ok(b.provider);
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
        identity: identity(), role: 'action', cwd: '/tmp'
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

  // Storage tests moved to packages/session/test/index.test.js.
  // Session↔Storage round-trip tests remain here since they exercise
  // the Session.toJSON() contract.

  describe('ClaudeBackend', function claudeBackend() {
    it('extends CliAgent', function extendsCliAgent() {
      const a = new ClaudeBackend({
        identity: identity('claude', 0), role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof CliAgent);
      assert.ok(a instanceof Agent);
    });

    it('resolves model alias to provider identifier', function resolvesModel() {
      const a = new ClaudeBackend({
        identity: identity('claude', 1), role: 'action', cwd: '/tmp', model: 'fast'
      });
      assert.equal(a.model, 'claude-haiku-4-5-20251001');
    });

    it('resolves model via config override', function resolvesModelConfig() {
      const config = new Config();
      config.file = {
        backends: { claude: { models: { fast: { anthropic: 'custom-haiku' } } } }
      };
      const a = new ClaudeBackend({
        identity: identity('claude', 11), role: 'action', cwd: '/tmp',
        model: 'fast', config
      });
      assert.equal(a.model, 'custom-haiku');
    });

    it('builds a claude command string', function buildsCommand() {
      const a = new ClaudeBackend({
        identity: identity('claude', 2), role: 'action', cwd: '/tmp', model: 'balanced'
      });
      assert.ok(a.command.startsWith('claude'));
      assert.ok(a.command.includes('--model'));
    });

    it('includes --dangerously-skip-permissions flag for action role', function hasSkipPermissions() {
      const a = new ClaudeBackend({
        identity: identity('claude', 5), role: 'action', cwd: '/tmp'
      });
      assert.ok(a.command.includes('--dangerously-skip-permissions'),
        'should include --dangerously-skip-permissions to bypass all dialogs');
    });

    it('diagnoses MCP approval dialog and provides a remedy', function diagnoseMcpApprovalDialog() {
      const output = [
        'Tool use',
        'loreli - plan (MCP)',
        'Do you want to proceed?',
        '1. Yes',
        "2. Yes, and don't ask again",
        '3. No'
      ].join('\n');

      const diagnosis = ClaudeBackend.diagnose(output);
      assert.ok(diagnosis, 'should diagnose MCP approval dialog');
      assert.equal(diagnosis.category, 'option_dialog');
      assert.deepEqual(diagnosis.remedy, ['2', 'Enter'],
        'should choose persistent approval then confirm');
    });

    it('diagnoses truncated MCP approval dialog without tool-call header', function diagnoseTruncatedMcpApprovalDialog() {
      const output = [
        'Manage plan discussions in the Loreli category.',
        'Do you want to proceed?',
        '1. Yes',
        "2. Yes, and don't ask again for loreli - plan commands in /tmp/workspace",
        '3. No'
      ].join('\n');

      const diagnosis = ClaudeBackend.diagnose(output);
      assert.ok(diagnosis, 'should diagnose approval dialog from bottom-panel capture');
      assert.equal(diagnosis.category, 'option_dialog');
      assert.deepEqual(diagnosis.remedy, ['2', 'Enter'],
        'should choose persistent approval when available');
    });

    it('uses --permission-mode plan for planner role', function planModeForPlanner() {
      const a = new ClaudeBackend({
        identity: identity('claude', 60), role: 'planner', cwd: '/tmp'
      });
      assert.ok(a.command.includes('--permission-mode plan'),
        'planner should spawn in plan mode');
      assert.ok(!a.command.includes('--dangerously-skip-permissions'),
        'planner should not include --dangerously-skip-permissions');
    });

    it('uses --dangerously-skip-permissions for reviewer role', function codingModeForReviewer() {
      const a = new ClaudeBackend({
        identity: identity('claude', 61), role: 'reviewer', cwd: '/tmp'
      });
      assert.ok(a.command.includes('--dangerously-skip-permissions'),
        'reviewer should use coding mode');
      assert.ok(!a.command.includes('--permission-mode plan'),
        'reviewer should not use plan mode');
    });

    it('includes --mcp-config pointing to scaffolded .mcp.json', async function hasMcpConfig() {
      const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
      const cwd = '/tmp/test-cwd-mcp-config';
      mkdirSync(cwd, { recursive: true });
      writeFileSync(`${cwd}/.mcp.json`, '{}');
      try {
        const a = new ClaudeBackend({
          identity: identity('claude', 6), role: 'action', cwd
        });
        assert.ok(a.command.includes(`--mcp-config ${cwd}/.mcp.json`),
          'should point --mcp-config to the scaffolded .mcp.json in cwd');
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });

    it('does not include --prompt flag (shell injection risk)', function noPromptFlag() {
      const a = new ClaudeBackend({
        identity: identity('claude', 7), role: 'action', cwd: '/tmp',
        prompt: 'Build the REST API'
      });
      assert.ok(!a.command.includes('--prompt'),
        'should not use --prompt flag (prompts delivered via send())');
    });

    it('includes --disallowedTools when config has deny list', function disallowedToolsFromConfig() {
      const config = new Config();
      // defaults include ['gh', 'curl'] — verify they appear as Bash globs
      const a = new ClaudeBackend({
        identity: identity('claude', 20), role: 'action', cwd: '/tmp', config
      });
      assert.ok(a.command.includes('--disallowedTools'), 'should include --disallowedTools flag');
      assert.ok(a.command.includes('Bash(gh:*)'), 'should format gh as Bash(gh:*) glob');
      assert.ok(a.command.includes('Bash(curl:*)'), 'should format curl as Bash(curl:*) glob');
    });

    it('omits --disallowedTools when deny list is empty', function noDisallowedToolsWhenEmpty() {
      const config = new Config();
      config.merge({ agents: { disallowedTools: [] } });
      const a = new ClaudeBackend({
        identity: identity('claude', 21), role: 'action', cwd: '/tmp', config
      });
      assert.ok(!a.command.includes('--disallowedTools'), 'should omit flag when deny list is empty');
    });

    it('omits --disallowedTools when no config provided', function noDisallowedToolsNoConfig() {
      const a = new ClaudeBackend({
        identity: identity('claude', 22), role: 'action', cwd: '/tmp'
      });
      assert.ok(!a.command.includes('--disallowedTools'), 'should omit flag when no config');
    });

    it('includes GITHUB_TOKEN in process env when context has token', function githubTokenInEnv() {
      const a = new ClaudeBackend({
        identity: identity('claude', 50), role: 'action', cwd: '/tmp',
        context: { session: 's1', agent: 'claude-50', repo: 'o/r', token: 'ghp_test_claude_token_42' }
      });

      assert.ok(a._env, '_env should be defined');
      assert.equal(a._env.GITHUB_TOKEN, 'ghp_test_claude_token_42',
        'GITHUB_TOKEN should be in the claude process env for git push and MCP server auth');
    });

    it('spawns in tmux when available', async function spawnsTmux(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      try {
        execFileSync('which', ['claude'], { stdio: 'ignore' });
      } catch {
        t.skip('claude binary not installed');
        return;
      }

      const a = new ClaudeBackend({
        identity: identity('claude-spawn', 0), role: 'action', cwd: '/tmp',
        session: SESSION, readyTimeout: 0
      });
      await a.spawn();
      assert.equal(a.state, 'spawned');
      assert.ok(a.paneId);
      await a.stop();
    });

    it('writes multi-line prompt to file instead of sending directly', async function multiLinePromptToFile() {
      const cwd = await mkdtemp(join(tmpdir(), 'loreli-claude-ml-'));
      try {
        const a = new ClaudeBackend({
          identity: identity('claude-ml', 0), role: 'action', cwd
        });

        // Manually assign paneId so send() passes the spawned guard.
        // tmux.send will fail (no real pane) — we catch that and verify
        // the file was written, which is the real assertion.
        a.paneId = 'fake-pane';
        const message = 'line one\nline two\nline three';

        try {
          await a.send(message);
        } catch {
          // Expected: tmux.send fails on fake pane
        }

        const files = await readdir(join(cwd, '.loreli'));
        const taskFile = files.find(function isTask(f) { return f.startsWith('task-') && f.endsWith('.md'); });
        assert.ok(taskFile, 'should write a .loreli/task-*.md file for multi-line prompts');

        const content = await readFile(join(cwd, '.loreli', taskFile), 'utf8');
        assert.equal(content, message, 'file content should match the multi-line prompt');
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });

    it('waits for mcp-ready before sending when navigate timed out', async function sendWaitsMcpReady() {
      const cwd = await mkdtemp(join(tmpdir(), 'loreli-claude-mcp-wait-'));
      try {
        const a = new ClaudeBackend({
          identity: identity('claude-mcp-wait', 0), role: 'action', cwd,
          readyTimeout: 0
        });
        a.paneId = 'fake-pane';

        const mcpDir = join(cwd, '.loreli');
        await mkdir(mcpDir, { recursive: true });
        await writeFile(join(mcpDir, 'mcp-ready'), String(Date.now()));

        try {
          await a.send('line one\nline two');
        } catch {
          // tmux.send fails on fake pane — expected
        }

        assert.ok(!existsSync(join(mcpDir, 'mcp-ready')),
          'send() should consume mcp-ready file when navigate did not complete Phase 2');
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });

    it('polls for mcp-ready before sending when file appears after delay', async function sendPollsMcpReady() {
      const cwd = await mkdtemp(join(tmpdir(), 'loreli-claude-mcp-poll-'));
      try {
        const a = new ClaudeBackend({
          identity: identity('claude-mcp-poll', 0), role: 'action', cwd,
          readyTimeout: 0
        });
        a.paneId = 'fake-pane';

        const mcpDir = join(cwd, '.loreli');
        await mkdir(mcpDir, { recursive: true });

        const timer = setTimeout(function createReady() {
          writeFileSync(join(mcpDir, 'mcp-ready'), String(Date.now()));
        }, 500);

        const start = Date.now();
        try {
          await a.send('line one\nline two');
        } catch {
          // tmux.send fails on fake pane — expected
        } finally {
          clearTimeout(timer);
        }
        const elapsed = Date.now() - start;

        assert.ok(elapsed >= 400,
          `send() should poll for mcp-ready (elapsed: ${elapsed}ms, expected >= 400ms)`);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });
  });

  describe('CursorBackend', function cursorBackend() {
    /** Cursor identity with anthropic provider. */
    function cursorAnthropicIdentity(instance = 0) {
      return new Identity({
        name: 'cursor-anth',
        instance,
        faction: 'decepticons',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5-20250929',
        theme: 'transformers'
      });
    }

    /** Cursor identity with openai provider — tests multi-provider model resolution. */
    function cursorOpenaiIdentity(instance = 0) {
      return new Identity({
        name: 'cursor-oai',
        instance,
        faction: 'autobots',
        provider: 'openai',
        model: 'gpt-5.1-codex',
        theme: 'transformers'
      });
    }

    /** Cursor identity with cursor-openai virtual provider. */
    function cursorVirtualOpenaiIdentity(instance = 0) {
      return new Identity({
        name: 'cursor-voai',
        instance,
        faction: 'autobots',
        provider: 'cursor-openai',
        model: 'gpt-5.3-codex',
        theme: 'transformers'
      });
    }

    /** Cursor identity with cursor-anthropic virtual provider. */
    function cursorVirtualAnthropicIdentity(instance = 0) {
      return new Identity({
        name: 'cursor-vanth',
        instance,
        faction: 'decepticons',
        provider: 'cursor-anthropic',
        model: 'sonnet-4.5-thinking',
        theme: 'transformers'
      });
    }

    it('extends CliAgent', function extendsCliAgent() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(), role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof CliAgent);
      assert.ok(a instanceof Agent);
    });

    it('diagnoses plan-mode Ready to build dialog and proposes changes', function diagnoseReadyToBuildDialog() {
      const output = [
        'Plan',
        'Ready to build?',
        '1. Yes, build locally (b)',
        '2. No, propose changes (p or Esc)'
      ].join('\n');

      const diagnosis = CursorBackend.diagnose(output);
      assert.ok(diagnosis, 'should diagnose Cursor plan-mode ready-to-build dialog');
      assert.equal(diagnosis.category, 'option_dialog');
      assert.deepEqual(diagnosis.remedy, ['p'],
        'should choose propose-changes to keep planner in planning flow');
    });

    it('diagnoses initial plan prompt screen and nudges Enter', function diagnoseInitialPromptStall() {
      const output = [
        'Cursor Agent v2026.02.27',
        'Read the complete task instructions from /tmp/.loreli/task-123.md and execute them.',
        'Follow every instruction precisely.'
      ].join('\n');

      const diagnosis = CursorBackend.diagnose(output);
      assert.ok(diagnosis, 'should diagnose initial prompt-only screen');
      assert.equal(diagnosis.category, 'option_dialog');
      assert.deepEqual(diagnosis.remedy, ['Enter'],
        'should send Enter to continue when cursor is stuck on initial prompt');
    });

    it('includes GITHUB_TOKEN in process env when context has token', function githubTokenInEnv() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(50), role: 'action', cwd: '/tmp',
        context: { session: 's1', agent: 'cursor-50', repo: 'o/r', token: 'ghp_test_cursor_token_42' }
      });

      assert.ok(a._env, '_env should be defined');
      assert.equal(a._env.GITHUB_TOKEN, 'ghp_test_cursor_token_42',
        'GITHUB_TOKEN should be in the cursor process env for git push and MCP server auth');
    });

    it('resolves model alias for anthropic provider to cursor-agent name', function resolvesAnthropicModel() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(1), role: 'action', cwd: '/tmp',
        model: 'fast'
      });
      assert.equal(a.model, 'sonnet-4.5', 'should resolve to cursor-agent native name');
    });

    it('resolves model alias for openai provider to cursor-agent name', function resolvesOpenaiModel() {
      const a = new CursorBackend({
        identity: cursorOpenaiIdentity(1), role: 'action', cwd: '/tmp',
        model: 'fast'
      });
      assert.equal(a.model, 'gpt-5.3-codex-low', 'should resolve to cursor-agent native name');
    });

    it('resolves model alias for cursor-openai virtual provider', function resolvesVirtualOpenaiModel() {
      const a = new CursorBackend({
        identity: cursorVirtualOpenaiIdentity(), role: 'action', cwd: '/tmp',
        model: 'fast'
      });
      assert.equal(a.model, 'gpt-5.3-codex-low', 'vendor() should normalize cursor-openai to openai for model lookup');
    });

    it('resolves model alias for cursor-anthropic virtual provider', function resolvesVirtualAnthropicModel() {
      const a = new CursorBackend({
        identity: cursorVirtualAnthropicIdentity(), role: 'action', cwd: '/tmp',
        model: 'fast'
      });
      assert.equal(a.model, 'sonnet-4.5', 'vendor() should normalize cursor-anthropic to anthropic for model lookup');
    });

    it('resolves model via config override', function resolvesModelConfig() {
      const config = new Config();
      config.file = {
        backends: { cursor: { models: { fast: { anthropic: 'custom-cursor-model' } } } }
      };
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(11), role: 'action', cwd: '/tmp',
        model: 'fast', config
      });
      assert.equal(a.model, 'custom-cursor-model');
    });

    it('builds a cursor-agent command with all bypass flags', function buildsCommand() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(2), role: 'action', cwd: '/tmp',
        model: 'balanced'
      });
      assert.ok(a.command.startsWith('cursor-agent'));
      assert.ok(a.command.includes('--model'));
      assert.ok(a.command.includes('--workspace'));
      assert.ok(a.command.includes('--force'), 'should include --force for auto-approval');
      assert.ok(a.command.includes('--sandbox disabled'),
        'should include --sandbox disabled to skip sandbox prompts');
      assert.ok(a.command.includes('--approve-mcps'),
        'should include --approve-mcps to auto-approve scaffolded Loreli MCP');
    });

    it('uses --plan for planner role', function planModeForPlanner() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(60), role: 'planner', cwd: '/tmp'
      });
      assert.ok(a.command.includes('--plan'),
        'planner should spawn with --plan mode');
      assert.ok(a.command.includes('--force'),
        'planner should include --force to auto-approve tool calls in unattended plan mode');
      assert.ok(!a.command.includes('--sandbox disabled'),
        'planner should not disable sandbox in plan mode');
      assert.ok(a.command.includes('--approve-mcps'),
        'planner should include --approve-mcps for MCP startup');
    });

    it('uses --force and --sandbox disabled for reviewer role', function codingModeForReviewer() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(61), role: 'reviewer', cwd: '/tmp'
      });
      assert.ok(a.command.includes('--force'),
        'reviewer should include --force in coding mode');
      assert.ok(a.command.includes('--sandbox disabled'),
        'reviewer should include --sandbox disabled in coding mode');
      assert.ok(!a.command.includes('--plan'),
        'reviewer should not include --plan');
    });

    it('resolves anthropic powerful to cursor-agent native name', function resolvesAnthropicPowerful() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(4), role: 'action', cwd: '/tmp',
        model: 'powerful'
      });
      // Resolved directly from defaults.backends.cursor.models.powerful.anthropic
      assert.ok(a.command.includes('opus-4.6-thinking'));
    });

    it('resolves openai balanced to cursor-agent native name', function resolvesOpenaiBalanced() {
      const a = new CursorBackend({
        identity: cursorOpenaiIdentity(4), role: 'action', cwd: '/tmp',
        model: 'balanced'
      });
      // Resolved directly from defaults.backends.cursor.models.balanced.openai
      assert.ok(a.command.includes('gpt-5.3-codex'));
    });

    it('passes through unknown model names', function passthroughModel() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(6), role: 'action', cwd: '/tmp',
        model: 'gemini-3-pro'
      });
      assert.ok(a.command.includes('gemini-3-pro'));
    });

    it('preserves yin/yang pairing — same backend, different models per provider', function yinYang() {
      const anthropicAgent = new CursorBackend({
        identity: cursorAnthropicIdentity(0), role: 'action', cwd: '/tmp',
        model: 'balanced'
      });
      const openaiAgent = new CursorBackend({
        identity: cursorOpenaiIdentity(0), role: 'reviewer', cwd: '/tmp',
        model: 'balanced'
      });

      // Both use cursor-agent but with different models from different providers
      assert.ok(anthropicAgent.command.includes('cursor-agent'));
      assert.ok(openaiAgent.command.includes('cursor-agent'));
      // Resolved directly from config — no translation table needed
      assert.ok(anthropicAgent.command.includes('sonnet-4.5-thinking'), 'anthropic side should use sonnet');
      assert.ok(openaiAgent.command.includes('gpt-5.3-codex'), 'openai side should use gpt');
    });

    it('writes multi-line prompt to file instead of sending directly', async function multiLinePromptToFile() {
      const cwd = await mkdtemp(join(tmpdir(), 'loreli-cursor-ml-'));
      try {
        const a = new CursorBackend({
          identity: cursorAnthropicIdentity(20), role: 'action', cwd
        });

        // Manually assign paneId so send() passes the spawned guard.
        // tmux.send will fail (no real pane) — we catch that and verify
        // the file was written, which is the real assertion.
        a.paneId = 'fake-pane';
        const message = 'line one\nline two\nline three';

        try {
          await a.send(message);
        } catch {
          // Expected: tmux.send fails on fake pane
        }

        const files = await readdir(join(cwd, '.loreli'));
        const taskFile = files.find(function isTask(f) { return f.startsWith('task-') && f.endsWith('.md'); });
        assert.ok(taskFile, 'should write a .loreli/task-*.md file for multi-line prompts');

        const content = await readFile(join(cwd, '.loreli', taskFile), 'utf8');
        assert.equal(content, message, 'file content should match the multi-line prompt');
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });

    it('spawns in tmux when available', async function spawnsTmux(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      try {
        execFileSync('which', ['cursor-agent'], { stdio: 'ignore' });
      } catch {
        t.skip('cursor-agent binary not installed');
        return;
      }

      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(10), role: 'action', cwd: '/tmp',
        session: SESSION, readyTimeout: 0
      });
      await a.spawn();
      assert.equal(a.state, 'spawned');
      assert.ok(a.paneId);
      await a.stop();
    });

    it('does not modify command for deny list — hooks handle enforcement', function noDenyInCommand() {
      const config = new Config();
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(20), role: 'action', cwd: '/tmp', config
      });
      assert.ok(!a.command.includes('disallowed'), 'cursor-agent should not have disallowedTools flag');
      assert.ok(!a.command.includes('rules.prefix_rules'), 'cursor-agent should not have prefix_rules');
    });

    it('_navigate sends Enter to dismiss workspace trust dialog', { timeout: 30000 }, async function navigateTrustApproval(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      try {
        execFileSync('which', ['cursor-agent'], { stdio: 'ignore' });
      } catch {
        t.skip('cursor-agent binary not installed');
        return;
      }

      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(30), role: 'action', cwd: '/tmp',
        session: SESSION, readyTimeout: 60000
      });

      const cmd = a._shell(`exec ${a.command}`, a._env);
      a.paneId = await a._launch(cmd);
      a.transition('spawned');

      await a._navigate();

      const output = await a.tmux.capture(a.paneId);
      assert.ok(output.includes('Cursor Agent v') || output.includes('\u00b7'),
        '_navigate() must send trust approval so cursor-agent renders its TUI');
      await a.stop();
    });

    it('scaffold omits GITHUB_TOKEN from .cursor/mcp.json env section', function noTokenInCursorMcpEnv() {
      const context = {
        session: 'tok-test', agent: 'optimus-0', repo: 'o/r',
        home: '/tmp/.loreli', token: 'ghp_real_token_value'
      };
      const descriptor = CursorBackend.scaffold(context);
      const cursorConfig = descriptor.configs.find(function isCursorMcp(c) {
        return c.path === '.cursor/mcp.json';
      });
      assert.ok(cursorConfig, 'scaffold should include a .cursor/mcp.json config');

      const parsed = JSON.parse(cursorConfig.content);
      const envSection = parsed.mcpServers?.loreli?.env ?? {};

      assert.ok(!Object.hasOwn(envSection, 'GITHUB_TOKEN'),
        'cursor-agent CLI does not expand ${env:GITHUB_TOKEN} — token must NOT appear in .cursor/mcp.json env; rely on process env inheritance or envFile fallback');
    });

  });

  describe('CodexBackend', function codexBackend() {
    it('extends CliAgent', function extendsCliAgent() {
      const a = new CodexBackend({
        identity: identity('codex', 0), role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof CliAgent);
      assert.ok(a instanceof Agent);
    });

    it('resolves model alias to provider identifier', function resolvesModel() {
      const a = new CodexBackend({
        identity: identity('codex', 1), role: 'action', cwd: '/tmp', model: 'fast'
      });
      assert.equal(a.model, 'gpt-5-mini');
    });

    it('resolves model via config override', function resolvesModelConfig() {
      const config = new Config();
      config.file = {
        backends: { codex: { models: { fast: { openai: 'custom-gpt-fast' } } } }
      };
      const a = new CodexBackend({
        identity: identity('codex', 11), role: 'action', cwd: '/tmp',
        model: 'fast', config
      });
      assert.equal(a.model, 'custom-gpt-fast');
    });

    it('builds a codex command with required flags', function buildsCommand() {
      const a = new CodexBackend({
        identity: identity('codex', 3), role: 'action', cwd: '/tmp',
        model: 'balanced'
      });
      assert.ok(a.command.includes('codex'), 'should use codex');
      assert.ok(!a.command.includes('codex exec'), 'should use codex not codex exec');
      assert.ok(a.command.includes('--model'), 'should include --model');
      assert.ok(a.command.includes('-a never'), 'should disable approval prompts for unattended operation');
      assert.ok(a.command.includes('-s workspace-write'), 'should sandbox to workspace-write');
      assert.ok(!a.command.includes('--full-auto'), 'should not use --full-auto (maps to -a on-request which still prompts)');
      assert.ok(a.command.includes('--no-alt-screen'),
        'should include --no-alt-screen for tmux capture compatibility');
    });

    it('uses -s read-only for planner role', function planModeForPlanner() {
      const a = new CodexBackend({
        identity: identity('codex', 60), role: 'planner', cwd: '/tmp'
      });
      assert.ok(a.command.includes('-s read-only'),
        'planner should spawn with read-only sandbox');
      assert.ok(!a.command.includes('-s workspace-write'),
        'planner should not use workspace-write sandbox');
    });

    it('uses -s workspace-write for reviewer role', function codingModeForReviewer() {
      const a = new CodexBackend({
        identity: identity('codex', 61), role: 'reviewer', cwd: '/tmp'
      });
      assert.ok(a.command.includes('-s workspace-write'),
        'reviewer should use workspace-write sandbox');
      assert.ok(!a.command.includes('-s read-only'),
        'reviewer should not use read-only sandbox');
    });

    it('does not include prompt in command (delivered via stdin piping)', function noPromptInCommand() {
      const a = new CodexBackend({
        identity: identity('codex', 4), role: 'action', cwd: '/tmp',
        prompt: 'Fix the $(whoami) bug'
      });
      assert.ok(!a.command.includes('Fix the'),
        'prompt should not appear in command (shell injection risk)');
      assert.ok(!a.command.includes('$(whoami)'),
        'special characters should not be in command string');
    });

    it('includes -c flags for loreli MCP server when context is provided', function mcpConfigFlags() {
      const a = new CodexBackend({
        identity: identity('codex', 10), role: 'reviewer', cwd: '/tmp',
        context: { session: 'sess-123', agent: 'optimus-0', repo: 'owner/repo' }
      });

      assert.ok(a.command.includes("-c 'mcp_servers.loreli.command=\"npx\"'"),
        'should include -c flag for loreli MCP server command');
      assert.ok(a.command.includes("-c 'mcp_servers.loreli.args=[\"loreli\", \"mcp\"]'"),
        'should include -c flag for loreli MCP server args');
      assert.ok(a.command.includes("-c 'mcp_servers.loreli.env.LORELI_SESSION=\"sess-123\"'"),
        'should include -c flag for LORELI_SESSION env');
      assert.ok(a.command.includes("-c 'mcp_servers.loreli.env.LORELI_AGENT=\"optimus-0\"'"),
        'should include -c flag for LORELI_AGENT env');
      assert.ok(a.command.includes("-c 'mcp_servers.loreli.env.LORELI_REPO=\"owner/repo\"'"),
        'should include -c flag for LORELI_REPO env');
    });

    it('includes rules.prefix_rules when config has deny list', function prefixRulesFromConfig() {
      const config = new Config();
      const a = new CodexBackend({
        identity: identity('codex', 30), role: 'action', cwd: '/tmp', config
      });
      assert.ok(a.command.includes('rules.prefix_rules'), 'should include rules.prefix_rules flag');
      assert.ok(a.command.includes('"gh"'), 'should include gh as forbidden token');
      assert.ok(a.command.includes('"curl"'), 'should include curl as forbidden token');
      assert.ok(a.command.includes('forbidden'), 'should use forbidden decision');
    });

    it('omits rules flags when deny list is empty', function noRulesWhenEmpty() {
      const config = new Config();
      config.merge({ agents: { disallowedTools: [] } });
      const a = new CodexBackend({
        identity: identity('codex', 31), role: 'action', cwd: '/tmp', config
      });
      assert.ok(!a.command.includes('rules.prefix_rules'), 'should omit rules when deny list is empty');
    });

    it('omits rules flags when no config provided', function noRulesNoConfig() {
      const a = new CodexBackend({
        identity: identity('codex', 32), role: 'action', cwd: '/tmp'
      });
      assert.ok(!a.command.includes('rules.prefix_rules'), 'should omit rules when no config');
    });

    it('includes GITHUB_TOKEN in process env when context has token', function githubTokenInEnv() {
      const a = new CodexBackend({
        identity: identity('codex', 40), role: 'action', cwd: '/tmp',
        context: { session: 's1', agent: 'codex-40', repo: 'o/r', token: 'ghp_test_token_42' }
      });

      // The Codex process runs git commands as subprocesses. Those
      // subprocesses need GITHUB_TOKEN in their environment to authenticate
      // with GitHub. The MCP -c flags only set it for the MCP server
      // subprocess, not for direct git commands. Without GITHUB_TOKEN in
      // the process env, git push fails when the agent uses any git
      // directory other than our pre-configured one.
      assert.ok(a._env, '_env should be defined');
      assert.equal(a._env.GITHUB_TOKEN, 'ghp_test_token_42',
        'GITHUB_TOKEN should be in the codex process env for git push auth');
    });

    it('forwards token via env_vars and never embeds literal token in command', function tokenForwardingOnly() {
      const token = 'ghp_test_token_42';
      const a = new CodexBackend({
        identity: identity('codex', 41), role: 'action', cwd: '/tmp',
        context: { session: 's1', agent: 'codex-41', repo: 'o/r', token }
      });

      assert.ok(a.command.includes(`-c 'mcp_servers.loreli.env_vars=["GITHUB_TOKEN"]'`),
        'should forward GITHUB_TOKEN via mcp env_vars');
      assert.ok(!a.command.includes('mcp_servers.loreli.env.GITHUB_TOKEN'),
        'should not set literal GITHUB_TOKEN in -c env flags');
      assert.ok(!a.command.includes(token),
        'literal token must never appear in codex command string');
    });

    it('includes loreli MCP server config without context but omits env vars', function mcpNoContext() {
      const a = new CodexBackend({
        identity: identity('codex', 11), role: 'action', cwd: '/tmp'
      });
      assert.ok(a.command.includes('mcp_servers.loreli.command'),
        'should always include loreli MCP server command');
      assert.ok(!a.command.includes('LORELI_SESSION'),
        'should not include LORELI_SESSION without context');
    });

    it('spawn creates an interactive pane and transitions to spawned', async function spawnInteractive(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-launch-'));
      try {
        const a = new CodexBackend({
          identity: identity('codex-launch', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        a.command = 'sh -c "echo ready && sleep 30"';
        a.readyTimeout = 0;
        await a.spawn();
        assert.equal(a.state, 'spawned');
        assert.ok(a.paneId, 'should have a tmux pane ID');

        const alive = await a.alive();
        assert.equal(alive, true, 'pane should be alive with interactive process');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });

    it('send delivers single-line prompt via tmux send-keys', async function sendSingleLine(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-send-'));
      try {
        const a = new CodexBackend({
          identity: identity('codex-send', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        a.command = 'sh -c "read line && echo got: $line && sleep 30"';
        await a.spawn();
        await a.send('hello codex');

        await new Promise(function wait(r) { setTimeout(r, 500); });
        const output = await a.capture();
        assert.ok(output.includes('hello codex') || output.includes('got:'),
          'single-line prompt should reach the pane');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });

    it('send writes multi-line prompt to file', async function sendMultiLine(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-multiline-'));
      try {
        const a = new CodexBackend({
          identity: identity('codex-ml', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        a.command = 'sh -c "read line && echo got: $line && sleep 30"';
        await a.spawn();
        await a.send('line one\nline two');

        const files = await readdir(join(tmpCwd, '.loreli'));
        const prompts = files.filter(function isMd(f) { return f.endsWith('.md'); });
        assert.ok(prompts.length > 0, 'send() should write multi-line prompt to a .md file');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });
  });

  describe('BackendRegistry advanced', function backendRegistryAdvanced() {
    it('defaultBackend returns a string', async function defaultBackendReturns(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;
      const name = r.defaultBackend();
      assert.equal(typeof name, 'string');
      assert.ok(name.length > 0);
    });

    it('get returns backend metadata', async function getReturns(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;
      const avail = r.available();
      if (avail.length > 0) {
        const name = avail[0].name;
        const meta = r.get(name);
        assert.ok(meta);
        assert.ok(meta.cls);
      }
    });

    it('get returns undefined for unknown backend', function getUnknown() {
      const r = new BackendRegistry();
      assert.equal(r.get('nonexistent'), undefined);
    });
  });

  describe('BackendRegistry#forProvider', function forProviderSuite() {
    it('returns exact provider match when available', async function exactMatch(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;

      // If claude is discovered, forProvider('anthropic') returns it
      if (r.discovered.has('claude')) {
        assert.equal(r.forProvider('anthropic'), 'claude');
      }
      // If codex is discovered, forProvider('openai') returns it
      if (r.discovered.has('codex')) {
        assert.equal(r.forProvider('openai'), 'codex');
      }
    });

    it('falls back to multi-provider backend when no exact match', async function multiProviderFallback(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;
      if (!r.discovered.has('cursor')) {
        t.skip('cursor-agent not installed');
        return;
      }

      // Remove all provider-specific backends to force cursor fallback
      r.discovered.delete('claude');
      r.discovered.delete('codex');

      if (r.discovered.has('cursor')) {
        assert.equal(r.forProvider('anthropic'), 'cursor');
        assert.equal(r.forProvider('openai'), 'cursor');
      }
    });

    it('routes virtual cursor providers to cursor backend', async function virtualCursorProviders(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;
      if (!r.discovered.has('cursor')) {
        t.skip('cursor-agent not installed');
        return;
      }

      if (r.discovered.has('cursor')) {
        assert.equal(r.forProvider('cursor-openai'), 'cursor');
        assert.equal(r.forProvider('cursor-anthropic'), 'cursor');
      }
    });

    it('throws when no backends are available', function noBackendsThrows() {
      const r = new BackendRegistry();
      r.discovered.clear();
      assert.throws(() => r.forProvider('anthropic'), { message: /No backends available/ });
    });

    it('handles unknown providers gracefully', async function unknownProvider(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;

      // No backend has provider 'google', should still resolve
      const name = r.forProvider('google');
      assert.equal(typeof name, 'string');
      assert.ok(name.length > 0);
    });
  });

  describe('BackendRegistry#resolve', function resolveSuite() {
    it('returns explicit backend when provided and available', async function explicitOverride(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;

      const avail = r.available();
      if (avail.length > 0) {
        const name = avail[0].name;
        assert.equal(r.resolve('anthropic', name), name);
      }
    });

    it('delegates to forProvider when no explicit override', async function delegatesToForProvider(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;

      // Should produce the same result as forProvider
      assert.equal(r.resolve('anthropic'), r.forProvider('anthropic'));
      assert.equal(r.resolve('openai'), r.forProvider('openai'));
    });

    it('ignores explicit backend that is not registered', async function ignoresUnknown(t) {
      const r = await discoverOrSkip(t);
      if (!r) return;

      // 'nonexistent' is not registered, should fall through to forProvider
      const result = r.resolve('anthropic', 'nonexistent');
      assert.equal(result, r.forProvider('anthropic'));
    });
  });

  describe('models (resolution aliases)', function modelsModule() {
    it('exports resolve, env, format, list functions', function hasExports() {
      assert.equal(typeof models.resolve, 'function');
      assert.equal(typeof models.env, 'function');
      assert.equal(typeof models.format, 'function');
      assert.equal(typeof models.list, 'function');
    });

    it('resolves "fast" for claude/anthropic from defaults', function resolvesFastClaude() {
      assert.equal(models.resolve('fast', 'claude', 'anthropic'), 'claude-haiku-4-5-20251001');
    });

    it('resolves "fast" for codex/openai from defaults', function resolvesFastCodex() {
      assert.equal(models.resolve('fast', 'codex', 'openai'), 'gpt-5-mini');
    });

    it('resolves "balanced" for codex/openai from defaults', function resolvesBalancedCodex() {
      assert.equal(models.resolve('balanced', 'codex', 'openai'), 'gpt-5.1-codex');
    });

    it('resolves "balanced" for claude/anthropic from defaults', function resolvesBalancedClaude() {
      assert.equal(models.resolve('balanced', 'claude', 'anthropic'), 'claude-sonnet-4-5-20250929');
    });

    it('resolves "powerful" for codex/openai from defaults', function resolvesPowerfulCodex() {
      assert.equal(models.resolve('powerful', 'codex', 'openai'), 'gpt-5.2-pro');
    });

    it('resolves "powerful" for claude/anthropic from defaults', function resolvesPowerfulClaude() {
      assert.equal(models.resolve('powerful', 'claude', 'anthropic'), 'claude-opus-4-5-20251101');
    });

    it('resolves cursor/anthropic to cursor-agent native names', function resolvesCursorAnthropic() {
      assert.equal(models.resolve('fast', 'cursor', 'anthropic'), 'sonnet-4.5');
      assert.equal(models.resolve('balanced', 'cursor', 'anthropic'), 'sonnet-4.5-thinking');
      assert.equal(models.resolve('powerful', 'cursor', 'anthropic'), 'opus-4.6-thinking');
    });

    it('resolves cursor/openai to cursor-agent native names', function resolvesCursorOpenai() {
      assert.equal(models.resolve('fast', 'cursor', 'openai'), 'gpt-5.3-codex-low');
      assert.equal(models.resolve('balanced', 'cursor', 'openai'), 'gpt-5.3-codex');
      assert.equal(models.resolve('powerful', 'cursor', 'openai'), 'gpt-5.1-codex-max');
    });

    it('passes through exact model strings', function passesThrough() {
      assert.equal(models.resolve('gpt-4o-mini', 'codex', 'openai'), 'gpt-4o-mini');
    });

    it('passes through unknown alias for unknown backend', function unknownBackendPassthrough() {
      assert.equal(models.resolve('fast', 'phantom', 'google'), 'fast');
    });

    it('passes through unknown alias for known backend', function unknownAliasPassthrough() {
      assert.equal(models.resolve('turbo', 'codex', 'openai'), 'turbo');
    });

    it('config overrides take precedence over defaults', function configOverrides() {
      const config = new Config();
      config.file = {
        backends: {
          codex: { models: { fast: { openai: 'custom-gpt-fast' } } }
        }
      };
      assert.equal(models.resolve('fast', 'codex', 'openai', config), 'custom-gpt-fast');
      // Other aliases still fall back to defaults
      assert.equal(models.resolve('balanced', 'codex', 'openai', config), 'gpt-5.1-codex');
    });

    it('config overrides from merge take highest precedence', function configMergeOverrides() {
      const config = new Config();
      config.file = {
        backends: { claude: { models: { fast: { anthropic: 'from-file' } } } }
      };
      config.merge({
        backends: { claude: { models: { fast: { anthropic: 'from-merge' } } } }
      });
      assert.equal(models.resolve('fast', 'claude', 'anthropic', config), 'from-merge');
    });

    it('custom tiers in config are resolvable', function customTiers() {
      const config = new Config();
      config.file = {
        backends: {
          custom: { models: { turbo: { google: 'gemini-3-pro' } } }
        }
      };
      assert.equal(models.resolve('turbo', 'custom', 'google', config), 'gemini-3-pro');
    });

    it('resolve works without config parameter', function noConfigParam() {
      assert.equal(models.resolve('balanced', 'claude', 'anthropic'), 'claude-sonnet-4-5-20250929');
    });

    it('discovery layer takes precedence over static defaults', function discoveryOverridesDefaults() {
      const discovered = new Map([
        ['cursor', {
          models: [
            { id: 'sonnet-4.7', provider: 'anthropic', tier: 'balanced', marker: null },
            { id: 'opus-4.7-thinking', provider: 'anthropic', tier: 'powerful', marker: 'default' }
          ],
          tiers: {
            balanced: { anthropic: 'sonnet-4.7' },
            powerful: { anthropic: 'opus-4.7-thinking' }
          }
        }]
      ]);
      assert.equal(
        models.resolve('balanced', 'cursor', 'anthropic', undefined, discovered),
        'sonnet-4.7'
      );
    });

    it('config override takes precedence over discovery', function configOverridesDiscovery() {
      const config = new Config();
      config.file = {
        backends: { cursor: { models: { balanced: { anthropic: 'litellm-custom' } } } }
      };
      const discovered = new Map([
        ['cursor', {
          tiers: { balanced: { anthropic: 'sonnet-4.7' } },
          models: [{ id: 'sonnet-4.7', provider: 'anthropic', tier: 'balanced', marker: null }]
        }]
      ]);
      assert.equal(
        models.resolve('balanced', 'cursor', 'anthropic', config, discovered),
        'litellm-custom'
      );
    });

    it('falls back to static defaults when discovery has no matching tier', function discoveryFallsBackToDefaults() {
      const discovered = new Map([
        ['cursor', {
          tiers: { balanced: { anthropic: 'sonnet-4.7' } },
          models: [{ id: 'sonnet-4.7', provider: 'anthropic', tier: 'balanced', marker: null }]
        }]
      ]);
      assert.equal(
        models.resolve('fast', 'cursor', 'anthropic', undefined, discovered),
        'sonnet-4.5'
      );
    });

    it('validates static fallback against discovered models and warns on mismatch', function validatesStaticFallback() {
      const discovered = new Map([
        ['cursor', {
          tiers: {},
          models: [
            { id: 'sonnet-4.7', provider: 'anthropic', tier: 'balanced', marker: 'default' }
          ]
        }]
      ]);
      // 'sonnet-4.5' is the static default for cursor/fast/anthropic, but it's not
      // in the discovered list — resolve() warns and falls back to the default model
      const result = models.resolve('fast', 'cursor', 'anthropic', undefined, discovered);
      assert.equal(result, 'sonnet-4.7', 'should fall back to discovered default model');
    });

    it('env returns undefined for unknown backend with no process.env matches', function envUnknown() {
      // 'phantom' has no PREFIXES entry, so no inheritance and no config
      assert.equal(models.env('phantom'), undefined);
    });

    it('env inherits process.env vars matching backend prefixes', function envInherits() {
      const saved = process.env.ANTHROPIC_TEST_LORELI_INHERIT;
      try {
        process.env.ANTHROPIC_TEST_LORELI_INHERIT = 'inherited-value';
        const result = models.env('claude');
        assert.ok(result, 'should return an object when matching vars exist');
        assert.equal(result.ANTHROPIC_TEST_LORELI_INHERIT, 'inherited-value');
      } finally {
        if (saved === undefined) delete process.env.ANTHROPIC_TEST_LORELI_INHERIT;
        else process.env.ANTHROPIC_TEST_LORELI_INHERIT = saved;
      }
    });

    it('env config overrides process.env on key collision', function envConfigOverrides() {
      const saved = process.env.ANTHROPIC_BASE_URL;
      try {
        process.env.ANTHROPIC_BASE_URL = 'from-process';
        const config = new Config();
        config.file = {
          backends: {
            claude: {
              env: { ANTHROPIC_BASE_URL: 'from-config' },
              models: { fast: { anthropic: 'haiku' } }
            }
          }
        };
        const result = models.env('claude', config);
        assert.equal(result.ANTHROPIC_BASE_URL, 'from-config',
          'config should take precedence over process.env');
      } finally {
        if (saved === undefined) delete process.env.ANTHROPIC_BASE_URL;
        else process.env.ANTHROPIC_BASE_URL = saved;
      }
    });

    it('env returns configured env variables from config', function envFromConfig() {
      const config = new Config();
      config.file = {
        backends: {
          claude: {
            env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' },
            models: { fast: { anthropic: 'haiku' } }
          }
        }
      };
      const result = models.env('claude', config);
      assert.equal(result.ANTHROPIC_BASE_URL, 'https://proxy.example.com');
    });

    it('env merges process.env and config env', function envMerges() {
      const saved = process.env.CLAUDE_TEST_LORELI_MERGE;
      try {
        process.env.CLAUDE_TEST_LORELI_MERGE = 'from-process';
        const config = new Config();
        config.file = {
          backends: {
            claude: {
              env: { ANTHROPIC_CUSTOM: 'from-config' },
              models: { fast: { anthropic: 'haiku' } }
            }
          }
        };
        const result = models.env('claude', config);
        assert.equal(result.CLAUDE_TEST_LORELI_MERGE, 'from-process');
        assert.equal(result.ANTHROPIC_CUSTOM, 'from-config');
      } finally {
        if (saved === undefined) delete process.env.CLAUDE_TEST_LORELI_MERGE;
        else process.env.CLAUDE_TEST_LORELI_MERGE = saved;
      }
    });

    it('env does not inherit vars for unrelated prefixes', function envNoLeak() {
      const saved = process.env.OPENAI_TEST_LORELI_LEAK;
      try {
        process.env.OPENAI_TEST_LORELI_LEAK = 'should-not-appear';
        const result = models.env('claude');
        // OPENAI_ prefix is not in claude's PREFIXES
        assert.ok(!result?.OPENAI_TEST_LORELI_LEAK,
          'claude env should not inherit OPENAI_ vars');
      } finally {
        if (saved === undefined) delete process.env.OPENAI_TEST_LORELI_LEAK;
        else process.env.OPENAI_TEST_LORELI_LEAK = saved;
      }
    });

    it('env cursor backend inherits both ANTHROPIC_ and OPENAI_ vars', function envCursorBoth() {
      const savedA = process.env.ANTHROPIC_TEST_LORELI_CURSOR;
      const savedO = process.env.OPENAI_TEST_LORELI_CURSOR;
      try {
        process.env.ANTHROPIC_TEST_LORELI_CURSOR = 'anth-val';
        process.env.OPENAI_TEST_LORELI_CURSOR = 'oai-val';
        const result = models.env('cursor');
        assert.equal(result.ANTHROPIC_TEST_LORELI_CURSOR, 'anth-val');
        assert.equal(result.OPENAI_TEST_LORELI_CURSOR, 'oai-val');
      } finally {
        if (savedA === undefined) delete process.env.ANTHROPIC_TEST_LORELI_CURSOR;
        else process.env.ANTHROPIC_TEST_LORELI_CURSOR = savedA;
        if (savedO === undefined) delete process.env.OPENAI_TEST_LORELI_CURSOR;
        else process.env.OPENAI_TEST_LORELI_CURSOR = savedO;
      }
    });

    it('format returns empty string for undefined', function formatUndefined() {
      assert.equal(models.format(undefined), '');
      assert.equal(models.format(null), '');
    });

    it('format returns empty string for empty object', function formatEmpty() {
      assert.equal(models.format({}), '');
    });

    it('format generates shell export lines', function formatExports() {
      const result = models.format({ FOO: 'bar', BAZ: 'qux' });
      assert.ok(result.includes("export FOO='bar'"));
      assert.ok(result.includes("export BAZ='qux'"));
      assert.ok(result.endsWith('\n'));
    });

    it('format single-quotes values to prevent shell expansion', function formatQuotes() {
      const result = models.format({ URL: 'https://example.com/$path' });
      assert.ok(result.includes("export URL='https://example.com/$path'"),
        'values should be single-quoted to prevent $expansion');
    });

    it('inline returns empty string for undefined', function inlineUndefined() {
      assert.equal(models.inline(undefined), '');
      assert.equal(models.inline(null), '');
    });

    it('inline returns empty string for empty object', function inlineEmpty() {
      assert.equal(models.inline({}), '');
    });

    it('inline joins exports with && for single-line shell use', function inlineJoins() {
      const result = models.inline({ FOO: 'bar', BAZ: 'qux' });
      assert.ok(result.includes("export FOO='bar'"));
      assert.ok(result.includes("export BAZ='qux'"));
      assert.ok(result.includes(' && '), 'should use && separator');
      assert.ok(!result.includes('\n'), 'should not contain newlines');
    });

    it('inline single-quotes values to prevent shell expansion', function inlineQuotes() {
      const result = models.inline({ URL: 'https://example.com/$path' });
      assert.ok(result.includes("export URL='https://example.com/$path'"));
    });

    it('list returns all known aliases for a backend from defaults', function listAliases() {
      const aliases = models.list('claude');
      assert.ok(Array.isArray(aliases));
      assert.ok(aliases.includes('fast'));
      assert.ok(aliases.includes('balanced'));
      assert.ok(aliases.includes('powerful'));
      assert.equal(aliases.length, 3);
    });

    it('list returns aliases from config when provided', function listFromConfig() {
      const config = new Config();
      config.file = {
        backends: {
          claude: {
            models: {
              fast: { anthropic: 'custom' },
              balanced: { anthropic: 'custom' },
              powerful: { anthropic: 'custom' },
              turbo: { anthropic: 'custom' }
            }
          }
        }
      };
      const aliases = models.list('claude', config);
      assert.ok(aliases.includes('turbo'));
    });

    it('list throws when backend is missing', function listThrowsNoBackend() {
      assert.throws(function noArgs() { models.list(); }, { message: /requires a backend/ });
      assert.throws(function undefinedArg() { models.list(undefined); }, { message: /requires a backend/ });
      assert.throws(function emptyArg() { models.list(''); }, { message: /requires a backend/ });
    });

    it('list returns empty array for unknown backend', function listUnknown() {
      assert.deepEqual(models.list('phantom'), []);
    });

    // display() and infer() tests moved to @loreli/identity test suite
  });

  describe('Factory', function factorySuite() {
    it('creates an agent with correct identity and backend', async function createsAgent(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();

      const factory = new Factory({ backends, identities });
      const agent = await factory.create('anthropic', 'action', {
        theme: 'transformers',
        model: 'balanced'
      });

      assert.ok(agent, 'should return an agent');
      assert.ok(agent.identity, 'agent should have identity');
      assert.equal(agent.identity.provider, 'anthropic');
      assert.equal(agent.role, 'action');
      assert.equal(agent.state, 'idle', 'factory should not spawn');
    });

    it('creates agents for opposing providers', async function opposingProviders(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();

      const factory = new Factory({ backends, identities });
      const action = await factory.create('anthropic', 'action');
      const reviewer = await factory.create('openai', 'reviewer');

      assert.equal(action.identity.provider, 'anthropic');
      assert.equal(reviewer.identity.provider, 'openai');
      assert.notEqual(action.identity.faction, reviewer.identity.faction);
    });

    it('sets context.agent to identity name before backend construction', async function setsContextAgent(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const context = { session: 'test-sess', agent: null, repo: 'o/r' };
      const agent = await factory.create('openai', 'reviewer', { context });

      // The context object should have been mutated with the identity name
      assert.ok(context.agent, 'context.agent should be set after create()');
      assert.equal(context.agent, agent.identity.name, 'context.agent should match identity name');
    });

    it('creates working directory', async function createsCwd(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const agent = await factory.create('openai', 'reviewer');
      const stats = await stat(agent.cwd);
      assert.ok(stats.isDirectory(), 'cwd should be a directory');
    });

    it('threads denied list from config into context', async function threadsDenied(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const config = new Config();
      // defaults include ['gh', 'curl']
      const factory = new Factory({ backends, identities, config });

      const context = { session: 'deny-test', agent: null, repo: 'o/r' };
      await factory.create('anthropic', 'action', { context });

      assert.deepEqual(context.denied, ['gh', 'curl'], 'should thread deny list from config defaults');
    });

    it('does not override explicitly provided denied list in context', async function preservesExplicitDenied(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const config = new Config();
      const factory = new Factory({ backends, identities, config });

      const context = { session: 'deny-explicit', agent: null, repo: 'o/r', denied: ['wget'] };
      await factory.create('openai', 'reviewer', { context });

      assert.deepEqual(context.denied, ['wget'], 'should preserve explicitly provided denied list');
    });

    it('scaffolds deny.sh when config has deny list and context is provided', async function scaffoldsDenyViaFactory(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const config = new Config();
      const factory = new Factory({ backends, identities, config });

      const context = { session: 'deny-scaffold', agent: null, repo: 'o/r' };
      const agent = await factory.create('anthropic', 'action', { context });

      // deny.sh should be scaffolded in the agent's cwd
      const script = await readFile(join(agent.cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(script.includes('gh'), 'deny.sh should block gh');
      assert.ok(script.includes('curl'), 'deny.sh should block curl');
      assert.ok(script.includes('exit 2'), 'deny.sh should exit 2 to block');
    });

    it('uses resolved single theme when opts.theme is provided', async function explicitTheme(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const agent = await factory.create('openai', 'action', { theme: 'pokemon' });
      assert.equal(agent.identity.theme, 'pokemon');
    });

    it('falls back to transformers when no theme is provided', async function defaultTheme(t) {
      const backends = await discoverOrSkip(t);
      if (!backends) return;
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const agent = await factory.create('openai', 'action');
      assert.equal(agent.identity.theme, 'transformers');
    });

  });

  describe('shell injection safety', function shellInjection() {
    it('codex command does not interpolate special characters', function codexSafe() {
      const a = new CodexBackend({
        identity: identity('codex-safe', 0), role: 'action', cwd: '/tmp',
        prompt: '$(whoami) && rm -rf /'
      });
      // The prompt should NOT appear in the command string at all.
      // Prompts are delivered via stdin piping in send(), not in the command.
      assert.ok(!a.command.includes('$(whoami)'),
        'command should not contain shell-expandable prompt text');
      assert.ok(!a.command.includes('rm -rf'),
        'command should not contain dangerous prompt text');
    });

    it('claude command does not include --prompt flag', function claudeSafe() {
      const a = new ClaudeBackend({
        identity: identity('claude-safe', 0), role: 'action', cwd: '/tmp',
        prompt: '$(whoami)'
      });
      assert.ok(!a.command.includes('--prompt'),
        'claude should not use --prompt flag');
      assert.ok(!a.command.includes('$(whoami)'),
        'command should not contain shell-expandable text');
    });
  });

  describe('output', function outputSuite() {
    it('exports strip, truncate, and clean', function exportsAll() {
      assert.equal(typeof output.strip, 'function');
      assert.equal(typeof output.truncate, 'function');
      assert.equal(typeof output.clean, 'function');
    });

    it('strip removes ANSI escape codes', function stripAnsi() {
      const colored = '\x1b[31mred text\x1b[0m';
      assert.equal(output.strip(colored), 'red text');
    });

    it('strip removes OSC sequences', function stripOsc() {
      const titled = '\x1b]0;Window Title\x07normal text';
      assert.equal(output.strip(titled), 'normal text');
    });

    it('strip handles text without ANSI codes', function stripClean() {
      assert.equal(output.strip('plain text'), 'plain text');
    });

    it('truncate keeps text under limit', function truncateUnder() {
      const short = 'hello';
      assert.equal(output.truncate(short, 100), 'hello');
    });

    it('truncate cuts from the beginning and prepends marker', function truncateOver() {
      const long = 'a'.repeat(200);
      const result = output.truncate(long, 50);
      assert.ok(result.startsWith('...(truncated)'));
      assert.ok(result.length <= 50 + '...(truncated)\n'.length);
    });

    it('clean combines strip and truncate', function cleanBoth() {
      const messy = '\x1b[31m' + 'x'.repeat(200) + '\x1b[0m';
      const result = output.clean(messy, 50);
      assert.ok(!result.includes('\x1b'), 'should not contain ANSI');
      assert.ok(result.startsWith('...(truncated)'), 'should be truncated');
    });

    it('exports ANSI_RE regex and MAX_CHARS constant', function exportsConstants() {
      assert.ok(output.ANSI_RE instanceof RegExp);
      assert.equal(typeof output.MAX_CHARS, 'number');
      assert.equal(output.MAX_CHARS, 12000);
    });
  });

  describe('oneshot', function oneshotSuite() {
    describe('CliAgent#oneshot (base)', function baseSuite() {
      it('throws by default — backends must override', async function throwsBase() {
        await assert.rejects(
          () => CliAgent.oneshot('hello'),
          { message: /Backend does not support oneshot/ }
        );
      });
    });

    describe('CliAgent._exec', function execSuite() {
      it('runs a binary and returns trimmed stdout', async function runsEcho() {
        const result = await CliAgent._exec('echo', ['hello world'], {});
        assert.equal(result, 'hello world');
      });

      it('rejects when binary does not exist', async function rejectsBadBinary() {
        await assert.rejects(
          () => CliAgent._exec('nonexistent-binary-xyz', [], {}),
          function isSpawnError(err) {
            return err.code === 'ENOENT';
          }
        );
      });

      it('merges env vars into subprocess environment', async function mergesEnv() {
        const result = await CliAgent._exec(
          'node', ['-e', 'process.stdout.write(process.env.LORELI_TEST_VAR)'],
          { LORELI_TEST_VAR: 'injected' }
        );
        assert.equal(result, 'injected');
      });
    });

    describe('ClaudeBackend.oneshot', function claudeOneshotSuite() {
      it('is a static method', function isStatic() {
        assert.equal(typeof ClaudeBackend.oneshot, 'function');
      });

      it('returns a non-empty string from a real CLI call', { timeout: 120000 }, async function realCall(t) {
        try { execFileSync('which', ['claude']); }
        catch { t.skip('claude CLI not installed'); return; }

        const result = await ClaudeBackend.oneshot(
          'Reply with exactly the word PONG and nothing else.',
          { model: 'fast', timeout: 90000 }
        );
        assert.equal(typeof result, 'string');
        assert.ok(result.length > 0, 'should return a non-empty response');
      });

      it('resolves model alias for the oneshot call', { timeout: 120000 }, async function resolvesModel(t) {
        try { execFileSync('which', ['claude']); }
        catch { t.skip('claude CLI not installed'); return; }

        const config = new Config();
        config.file = {
          backends: { claude: { models: { fast: { anthropic: 'claude-haiku-4-5-20251001' } } } }
        };

        const result = await ClaudeBackend.oneshot(
          'Reply with exactly the word PONG and nothing else.',
          { model: 'fast', config, timeout: 90000 }
        );
        assert.equal(typeof result, 'string');
        assert.ok(result.length > 0);
      });
    });

    describe('CodexBackend.oneshot', function codexOneshotSuite() {
      it('is a static method', function isStatic() {
        assert.equal(typeof CodexBackend.oneshot, 'function');
      });

      it('returns a non-empty string from a real CLI call', { timeout: 120000 }, async function realCall(t) {
        try { execFileSync('which', ['codex']); }
        catch { t.skip('codex CLI not installed'); return; }

        const result = await CodexBackend.oneshot(
          'Reply with exactly the word PONG and nothing else.',
          { model: 'fast', timeout: 90000 }
        );
        assert.equal(typeof result, 'string');
        assert.ok(result.length > 0, 'should return a non-empty response');
      });
    });

    describe('CursorBackend.oneshot', function cursorOneshotSuite() {
      it('is a static method', function isStatic() {
        assert.equal(typeof CursorBackend.oneshot, 'function');
      });

      it('returns a non-empty string from a real CLI call', { timeout: 120000 }, async function realCall(t) {
        try { execFileSync('which', ['cursor-agent']); }
        catch { t.skip('cursor-agent CLI not installed'); return; }

        const result = await CursorBackend.oneshot(
          'Reply with exactly the word PONG and nothing else.',
          { model: 'fast', timeout: 90000 }
        );
        assert.equal(typeof result, 'string');
        assert.ok(result.length > 0, 'should return a non-empty response');
      });
    });

    describe('BackendRegistry#oneshot', function registryOneshotSuite() {
      it('delegates to the default backend', { timeout: 120000 }, async function delegates(t) {
        const r = await discoverOrSkip(t);
        if (!r) return;

        const result = await r.oneshot(
          'Reply with exactly the word PONG and nothing else.',
          { model: 'fast', timeout: 90000 }
        );
        assert.equal(typeof result, 'string');
        assert.ok(result.length > 0, 'should return a non-empty response');
      });

      it('rejects when no backends are available', async function rejectsEmpty(t) {
        const r = new BackendRegistry();
        // discover() finds real CLIs on this machine — skip when
        // backends exist since we cannot test the empty-registry
        // path without removing binaries from PATH.
        await r.discover();
        if (r.discovered.size > 0) {
          t.skip('backends are available on this machine');
          return;
        }
        await assert.rejects(
          () => r.oneshot('hello'),
          function isError(err) {
            return err instanceof Error;
          }
        );
      });
    });
  });
});
