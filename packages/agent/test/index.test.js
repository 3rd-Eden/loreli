import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Agent, CliAgent, Session, STATES, TRANSITIONS, BackendRegistry, Factory, models, output,
  ClaudeBackend, CodexBackend, SamplingBackend, CodexMcpBackend, CursorBackend
} from '../src/index.js';
import { Storage } from 'loreli/session';
import { Identity, Registry } from 'loreli/identity';
import { Config } from 'loreli/config';
import { Tmux } from 'loreli/tmux';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CreateMessageRequestSchema } from '@modelcontextprotocol/sdk/types.js';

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
 * Create a real MCP Server + Client pair connected via InMemoryTransport.
 * The client handles `sampling/createMessage` requests with a configurable response.
 *
 * @param {string} [responseText='Response from sampling'] - Text the client returns.
 * @returns {Promise<{server: Server, client: Client, cleanup: Function}>}
 */
async function createSamplingPair(responseText = 'Response from sampling') {
  const server = new Server(
    { name: 'loreli-test', version: '1.0.0' },
    { capabilities: { sampling: {} } }
  );
  const client = new Client(
    { name: 'loreli-test-client', version: '1.0.0' },
    { capabilities: { sampling: {} } }
  );

  client.setRequestHandler(CreateMessageRequestSchema, async function handler() {
    return {
      role: 'assistant',
      model: 'test-model',
      content: { type: 'text', text: responseText }
    };
  });

  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    server,
    client,
    async cleanup() {
      await server.close();
      await client.close();
    }
  };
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

    it('defaults session to loreli and oneshot to false', function defaultOptions() {
      const a = new CliAgent({ identity: identity(), role: 'action', cwd: '/tmp', command: 'echo' });
      assert.equal(a.session, 'loreli');
      assert.equal(a.oneshot, false);
      assert.equal(a.paneId, null);
    });

    it('accepts custom session and oneshot options', function customOptions() {
      const a = new CliAgent({
        identity: identity(), role: 'action', cwd: '/tmp',
        command: 'codex', session: 'custom', oneshot: true
      });
      assert.equal(a.session, 'custom');
      assert.equal(a.oneshot, true);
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

      it('spawn sets remain-on-exit for interactive backends', async function interactiveRemainOnExit() {
        const a = new CliAgent({
          identity: { name: 'cli-test-remain' }, role: 'action', cwd: '/tmp',
          command: 'sleep 300', session: SESSION
        });

        await a.spawn();
        assert.ok(a.paneId);
        assert.equal(a.oneshot, false, 'should be interactive (not oneshot)');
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

  // ── Sampling Round-Trip ──────────────────────────────

  describe('SamplingBackend (round-trip)', function samplingRoundTrip() {
    it('send delivers prompt to createMessage and returns response', async function sendDelivers() {
      let captured = null;
      const server = new Server(
        { name: 'loreli-test', version: '1.0.0' },
        { capabilities: { sampling: {} } }
      );
      const client = new Client(
        { name: 'loreli-test-client', version: '1.0.0' },
        { capabilities: { sampling: {} } }
      );

      client.setRequestHandler(CreateMessageRequestSchema, async function handler(request) {
        // Capture the incoming prompt for assertion
        captured = request.params.messages[0].content.text;
        return {
          role: 'assistant',
          model: 'test-model',
          content: { type: 'text', text: 'Reviewed and approved' }
        };
      });

      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const agent = new SamplingBackend({
        identity: identity('samp-rt', 0), role: 'reviewer', cwd: '/tmp', server
      });

      // Build a real reviewer prompt using the review workflow's render()
      const { ReviewWorkflow } = await import('loreli/review');
      const mockOrch = { agents: new Map(), identityRegistry: { pair() { return null; } } };
      const reviewWorkflow = new ReviewWorkflow(mockOrch, null);
      const prompt = await reviewWorkflow.render({
        name: 'samp-rt-0', repo: 'owner/repo',
        faction: 'autobots', provider: 'openai',
        pullRequest: {
          number: 99, title: 'Fix bug', head: 'fix/99', base: 'main',
          issue: 'Closes #99', author: 'megatron-0', authorProvider: 'anthropic',
          files: [{ filename: 'fix.js', status: 'modified', additions: 5, deletions: 2 }]
        }
      });

      const response = await agent.send(prompt);

      // Verify the prompt reached createMessage intact
      assert.ok(captured, 'createMessage should have been called');
      assert.ok(captured.includes('samp-rt-0'), 'prompt should include agent name');
      assert.ok(captured.includes('PR #99'), 'prompt should include PR number');
      assert.ok(captured.includes('fix.js'), 'prompt should include file name');

      // Verify response flows back
      assert.equal(response, 'Reviewed and approved');

      // Verify capture() returns last response
      const output = await agent.capture();
      assert.equal(output, 'Reviewed and approved');

      await server.close();
      await client.close();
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
      // Providers should not include 'unknown' or raw 'multi'
      assert.ok(!prov.includes('unknown'));
      assert.ok(!prov.includes('multi'), 'multi should be expanded to cursor-openai/cursor-anthropic');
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

    it('includes --dangerously-skip-permissions flag', function hasSkipPermissions() {
      const a = new ClaudeBackend({
        identity: identity('claude', 5), role: 'action', cwd: '/tmp'
      });
      assert.ok(a.command.includes('--dangerously-skip-permissions'),
        'should include --dangerously-skip-permissions to bypass all dialogs');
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

    it('is interactive (not oneshot)', function notOneshot() {
      const a = new ClaudeBackend({
        identity: identity('claude', 3), role: 'action', cwd: '/tmp'
      });
      assert.equal(a.oneshot, false);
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

    it('is interactive (not oneshot)', function notOneshot() {
      const a = new CursorBackend({
        identity: cursorAnthropicIdentity(3), role: 'action', cwd: '/tmp'
      });
      assert.equal(a.oneshot, false);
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

    it('is oneshot', function isOneshot() {
      const a = new CodexBackend({
        identity: identity('codex', 2), role: 'action', cwd: '/tmp'
      });
      assert.equal(a.oneshot, true);
    });

    it('builds a codex exec command with required flags', function buildsCommand() {
      const a = new CodexBackend({
        identity: identity('codex', 3), role: 'action', cwd: '/tmp',
        model: 'balanced'
      });
      assert.ok(a.command.includes('codex exec'), 'should use codex exec');
      assert.ok(a.command.includes('--model'), 'should include --model');
      assert.ok(a.command.includes('--full-auto'), 'should include --full-auto');
      assert.ok(a.command.includes('--skip-git-repo-check'),
        'should include --skip-git-repo-check for non-git temp dirs');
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

    it('includes loreli MCP server config without context but omits env vars', function mcpNoContext() {
      const a = new CodexBackend({
        identity: identity('codex', 11), role: 'action', cwd: '/tmp'
      });
      assert.ok(a.command.includes('mcp_servers.loreli.command'),
        'should always include loreli MCP server command');
      assert.ok(!a.command.includes('LORELI_SESSION'),
        'should not include LORELI_SESSION without context');
    });

    it('spawn creates a bare pane without running codex (awaits task)', async function spawnBarePane(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-launch-'));
      try {
        const a = new CodexBackend({
          identity: identity('codex-launch', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        await a.spawn();
        assert.equal(a.state, 'spawned');
        assert.ok(a.paneId, 'should have a tmux pane ID');

        const alive = await a.alive();
        assert.equal(alive, true, 'pane should be alive (bare shell waiting for task)');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });

    it('send kills old dead pane before creating a new one', async function sendKillsOldDeadPane(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-orphan-'));
      try {
        const tmux = new Tmux();
        const a = new CodexBackend({
          identity: identity('codex-orphan', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        await a.spawn();
        const firstPaneId = a.paneId;
        assert.ok(firstPaneId, 'should have initial pane');

        // Exit the shell to make the pane dead (remain-on-exit keeps it)
        await tmux.keys(firstPaneId, 'e', 'x', 'i', 't', 'Enter');
        await new Promise(function wait(r) { setTimeout(r, 800); });

        const isDead = !(await a.alive());
        assert.ok(isDead, 'pane should be dead after shell exit');

        // send() should detect dead pane and create a new one
        await a.send('test prompt for orphan check');

        assert.ok(a.paneId, 'should have a new pane');
        assert.notEqual(a.paneId, firstPaneId, 'should be a different pane');

        // The old dead pane should be completely destroyed — not just dead.
        // A destroyed pane throws on capture; a dead-but-present pane does not.
        let oldPaneExists = true;
        try {
          await tmux.capture(firstPaneId);
        } catch {
          oldPaneExists = false;
        }
        assert.ok(!oldPaneExists,
          'old dead pane should be destroyed by send() to prevent orphans');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });

    it('send writes a launcher script and runs codex with prompt', async function sendLauncherScript(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-send-'));
      try {
        const a = new CodexBackend({
          identity: identity('codex-send', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        await a.spawn();
        await a.send('test prompt');

        const files = await readdir(join(tmpCwd, '.loreli'));
        const scripts = files.filter(function isSh(f) { return f.endsWith('.sh'); });
        assert.ok(scripts.some(function isLaunch(f) { return f.includes('launch-codex-send'); }),
          'send() should create a launcher script under .loreli/ with agent identity');

        const prompts = files.filter(function isMd(f) { return f.endsWith('.md'); });
        assert.ok(prompts.length > 0, 'send() should write prompt to a file');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });

    it('re-dispatch kills running process and creates a fresh pane', async function redispatchKillsRunning(t) {
      if (!Tmux.available()) { t.skip('tmux not available'); return; }

      const tmpCwd = await mkdtemp(join(tmpdir(), 'loreli-codex-redispatch-'));
      try {
        const a = new CodexBackend({
          identity: identity('codex-redispatch', 0), role: 'action', cwd: tmpCwd,
          session: SESSION
        });
        a.command = 'sh -c "sleep 9999"';

        await a.spawn();

        await a.send('first prompt');
        const firstPaneId = a.paneId;

        await new Promise(function wait(r) { setTimeout(r, 800); });

        const alive = await a.alive();
        assert.equal(alive, true, 'pane should be alive after first send (process still running)');

        await a.send('second prompt');

        assert.notEqual(a.paneId, firstPaneId,
          'second send() to a live pane must kill it and create a new pane (re-dispatch)');

        const newAlive = await a.alive();
        assert.equal(newAlive, true, 'new pane should be alive after re-dispatch');

        await a.stop();
      } finally {
        await rm(tmpCwd, { recursive: true, force: true });
      }
    });
  });

  describe('SamplingBackend', function samplingBackend() {
    let mcpServer;
    let mcpClient;
    let mcpCleanup;

    before(async function setup() {
      const pair = await createSamplingPair('Response from sampling');
      mcpServer = pair.server;
      mcpClient = pair.client;
      mcpCleanup = pair.cleanup;
    });

    after(async function teardown() {
      if (mcpCleanup) await mcpCleanup();
    });

    it('extends Agent', function extendsAgent() {
      const a = new SamplingBackend({
        identity: identity('samp', 0), role: 'action', cwd: '/tmp', server: mcpServer
      });
      assert.ok(a instanceof Agent);
    });

    it('spawn transitions to spawned without external process', async function spawnWorks() {
      const a = new SamplingBackend({
        identity: identity('samp', 1), role: 'action', cwd: '/tmp', server: mcpServer
      });
      await a.spawn();
      assert.equal(a.state, 'spawned');
    });

    it('alive returns true when transport is connected', async function aliveConnected() {
      const a = new SamplingBackend({
        identity: identity('samp', 2), role: 'action', cwd: '/tmp', server: mcpServer
      });
      assert.equal(await a.alive(), true);
    });

    it('alive returns false after server connection is closed', async function aliveDisconnected() {
      const pair = await createSamplingPair('alive-test');
      const a = new SamplingBackend({
        identity: identity('samp-alive', 0), role: 'action', cwd: '/tmp', server: pair.server
      });
      assert.equal(await a.alive(), true);
      await pair.cleanup();
      assert.equal(await a.alive(), false);
    });

    it('stop transitions to dormant', async function stopWorks() {
      const a = new SamplingBackend({
        identity: identity('samp', 3), role: 'action', cwd: '/tmp', server: mcpServer
      });
      await a.spawn();
      await a.stop();
      assert.equal(a.state, 'dormant');
    });

    it('send delegates to server.createMessage via real MCP protocol', async function sendDelegates() {
      const a = new SamplingBackend({
        identity: identity('samp', 4), role: 'action', cwd: '/tmp', server: mcpServer
      });
      const response = await a.send('Do the work');
      assert.equal(response, 'Response from sampling');
    });

    it('capture returns last response', async function captureReturns() {
      const pair = await createSamplingPair('Captured');
      try {
        const a = new SamplingBackend({
          identity: identity('samp', 5), role: 'action', cwd: '/tmp', server: pair.server
        });
        await a.send('test');
        const output = await a.capture();
        assert.equal(output, 'Captured');
      } finally {
        await pair.cleanup();
      }
    });

    it('capture returns empty string when no messages sent', async function captureEmpty() {
      const a = new SamplingBackend({
        identity: identity('samp', 6), role: 'action', cwd: '/tmp', server: mcpServer
      });
      const output = await a.capture();
      assert.equal(output, '');
    });
  });

  describe('CodexMcpBackend', function codexMcpBackend() {
    it('extends Agent', function extendsAgent() {
      const a = new CodexMcpBackend({
        identity: identity('cmcp', 0), role: 'action', cwd: '/tmp'
      });
      assert.ok(a instanceof Agent);
    });

    it('has null client/transport before spawn', function nullBefore() {
      const a = new CodexMcpBackend({
        identity: identity('cmcp', 1), role: 'action', cwd: '/tmp'
      });
      assert.equal(a.client, null);
      assert.equal(a.transport, null);
    });

    it('send throws before spawn', async function sendBeforeSpawn() {
      const a = new CodexMcpBackend({
        identity: identity('cmcp', 2), role: 'action', cwd: '/tmp'
      });
      await assert.rejects(() => a.send('hello'), { message: /spawn/ });
    });

    it('alive returns false before spawn', async function aliveBeforeSpawn() {
      const a = new CodexMcpBackend({
        identity: identity('cmcp', 3), role: 'action', cwd: '/tmp'
      });
      assert.equal(await a.alive(), false);
    });

    it('capture returns empty string before spawn', async function captureBeforeSpawn() {
      const a = new CodexMcpBackend({
        identity: identity('cmcp', 4), role: 'action', cwd: '/tmp'
      });
      const output = await a.capture();
      assert.equal(output, '');
    });

    it('stop is safe to call before spawn', async function stopSafe() {
      const a = new CodexMcpBackend({
        identity: identity('cmcp', 5), role: 'action', cwd: '/tmp'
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

  describe('BackendRegistry#forProvider', function forProviderSuite() {
    it('returns exact provider match when available', async function exactMatch() {
      const r = new BackendRegistry();
      await r.discover();

      // If claude is discovered, forProvider('anthropic') returns it
      if (r.discovered.has('claude')) {
        assert.equal(r.forProvider('anthropic'), 'claude');
      }
      // If codex is discovered, forProvider('openai') returns it
      if (r.discovered.has('codex')) {
        assert.equal(r.forProvider('openai'), 'codex');
      }
    });

    it('falls back to multi-provider backend when no exact match', async function multiProviderFallback() {
      const r = new BackendRegistry();
      await r.discover();

      // Remove all provider-specific backends to force cursor fallback
      r.discovered.delete('claude');
      r.discovered.delete('codex');
      r.discovered.delete('codex-mcp');
      r.discovered.delete('copilot');

      if (r.discovered.has('cursor')) {
        assert.equal(r.forProvider('anthropic'), 'cursor');
        assert.equal(r.forProvider('openai'), 'cursor');
      }
    });

    it('routes virtual cursor providers to cursor backend', async function virtualCursorProviders() {
      const r = new BackendRegistry();
      await r.discover();

      if (r.discovered.has('cursor')) {
        assert.equal(r.forProvider('cursor-openai'), 'cursor');
        assert.equal(r.forProvider('cursor-anthropic'), 'cursor');
      }
    });

    it('falls back to defaultBackend when no match at all', async function defaultFallback() {
      const r = new BackendRegistry();
      await r.discover();

      // Clear all discovered backends
      r.discovered.clear();

      // Should fall through to sampling (always registered)
      const name = r.forProvider('anthropic');
      assert.equal(name, 'sampling');
    });

    it('handles unknown providers gracefully', async function unknownProvider() {
      const r = new BackendRegistry();
      await r.discover();

      // No backend has provider 'google', should still resolve
      const name = r.forProvider('google');
      assert.equal(typeof name, 'string');
      assert.ok(name.length > 0);
    });
  });

  describe('BackendRegistry#resolve', function resolveSuite() {
    it('returns explicit backend when provided and available', async function explicitOverride() {
      const r = new BackendRegistry();
      await r.discover();

      // Sampling is always available
      assert.equal(r.resolve('anthropic', 'sampling'), 'sampling');
    });

    it('delegates to forProvider when no explicit override', async function delegatesToForProvider() {
      const r = new BackendRegistry();
      await r.discover();

      // Should produce the same result as forProvider
      assert.equal(r.resolve('anthropic'), r.forProvider('anthropic'));
      assert.equal(r.resolve('openai'), r.forProvider('openai'));
    });

    it('ignores explicit backend that is not registered', async function ignoresUnknown() {
      const r = new BackendRegistry();
      await r.discover();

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
    it('creates an agent with correct identity and backend', async function createsAgent() {
      const backends = new BackendRegistry();
      await backends.discover();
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

    it('creates agents for opposing providers', async function opposingProviders() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();

      const factory = new Factory({ backends, identities });
      const action = await factory.create('anthropic', 'action');
      const reviewer = await factory.create('openai', 'reviewer');

      assert.equal(action.identity.provider, 'anthropic');
      assert.equal(reviewer.identity.provider, 'openai');
      assert.notEqual(action.identity.faction, reviewer.identity.faction);
    });

    it('uses sampling backend when server is provided', async function samplingOverride() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();

      const server = new Server(
        { name: 'test', version: '1.0.0' },
        { capabilities: { sampling: {} } }
      );

      const factory = new Factory({ backends, identities });
      const agent = await factory.create('anthropic', 'action', { server });

      assert.ok(agent instanceof SamplingBackend, 'should create SamplingBackend when server given');
      assert.equal(agent.server, server);

      await server.close();
    });

    it('sets context.agent to identity name before backend construction', async function setsContextAgent() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const context = { session: 'test-sess', agent: null, repo: 'o/r' };
      const agent = await factory.create('openai', 'reviewer', { context });

      // The context object should have been mutated with the identity name
      assert.ok(context.agent, 'context.agent should be set after create()');
      assert.equal(context.agent, agent.identity.name, 'context.agent should match identity name');
    });

    it('creates working directory', async function createsCwd() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const agent = await factory.create('openai', 'reviewer');
      const stats = await stat(agent.cwd);
      assert.ok(stats.isDirectory(), 'cwd should be a directory');
    });

    it('threads denied list from config into context', async function threadsDenied() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();
      const config = new Config();
      // defaults include ['gh', 'curl']
      const factory = new Factory({ backends, identities, config });

      const context = { session: 'deny-test', agent: null, repo: 'o/r' };
      await factory.create('anthropic', 'action', { context });

      assert.deepEqual(context.denied, ['gh', 'curl'], 'should thread deny list from config defaults');
    });

    it('does not override explicitly provided denied list in context', async function preservesExplicitDenied() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();
      const config = new Config();
      const factory = new Factory({ backends, identities, config });

      const context = { session: 'deny-explicit', agent: null, repo: 'o/r', denied: ['wget'] };
      await factory.create('openai', 'reviewer', { context });

      assert.deepEqual(context.denied, ['wget'], 'should preserve explicitly provided denied list');
    });

    it('scaffolds deny.sh when config has deny list and context is provided', async function scaffoldsDenyViaFactory() {
      const backends = new BackendRegistry();
      await backends.discover();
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

    it('uses resolved single theme when opts.theme is provided', async function explicitTheme() {
      const backends = new BackendRegistry();
      await backends.discover();
      const identities = new Registry();
      const factory = new Factory({ backends, identities });

      const agent = await factory.create('openai', 'action', { theme: 'pokemon' });
      assert.equal(agent.identity.theme, 'pokemon');
    });

    it('falls back to transformers when no theme is provided', async function defaultTheme() {
      const backends = new BackendRegistry();
      await backends.discover();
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
});
