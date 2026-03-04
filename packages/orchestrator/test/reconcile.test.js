/**
 * Reconcile tests — proactive pane liveness sweep.
 *
 * Tests the orchestrator's reconcile() method that detects dead tmux
 * panes and removes stale agents from the registry. This closes the
 * gap where team_status shows agents as "working" after their
 * underlying processes have died.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Orchestrator } from '../src/index.js';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Config } from 'loreli/config';

/**
 * Create a fake agent with controllable liveness.
 *
 * @param {object} opts - Signal overrides.
 * @param {string} [opts.name] - Agent identity name.
 * @param {boolean} [opts.alive] - Whether tmux pane is alive.
 * @param {string} [opts.state] - Initial agent state.
 * @param {string} [opts.role] - Agent role.
 * @param {string} [opts.provider] - Identity provider.
 * @returns {object} Fake agent with controllable signals.
 */
function fakeAgent(opts = {}) {
  let state = opts.state ?? 'working';
  let stopped = false;
  const name = opts.name ?? 'test-0';
  return {
    identity: {
      name,
      provider: opts.provider ?? 'anthropic',
      theme: 'transformers',
      faction: 'autobots'
    },
    role: opts.role ?? 'action',
    get state() { return state; },
    set state(v) { state = v; },
    paneId: '%42',
    async alive() { return opts.alive ?? true; },
    async capture() {
      if (opts.captureThrows) throw new Error('pane gone');
      return opts.captureOutput ?? 'output';
    },
    async stop() { stopped = true; state = 'dormant'; },
    get stopped() { return stopped; },
    canTransition(next) {
      const transitions = {
        idle: new Set(['spawned', 'dormant']),
        spawned: new Set(['working', 'standby', 'dormant']),
        working: new Set(['standby', 'reviewing', 'awaiting_hitl', 'dormant']),
        standby: new Set(['working', 'reviewing', 'awaiting_hitl', 'dormant']),
        reviewing: new Set(['working', 'standby', 'awaiting_hitl', 'dormant']),
        awaiting_hitl: new Set(['working', 'standby', 'dormant']),
        dormant: new Set(['spawned'])
      };
      return transitions[state]?.has(next) ?? false;
    },
    transition(next) { state = next; }
  };
}

/**
 * Create an orchestrator for reconcile testing.
 *
 * @returns {Orchestrator}
 */
function setup() {
  const config = new Config();
  const registry = new Registry();
  const backends = new BackendRegistry();

  return new Orchestrator({
    hub: {},
    identityRegistry: registry,
    backendRegistry: backends,
    storage: { home: '/tmp' },
    config
  });
}

describe('Orchestrator', { concurrency: 1 }, function orchestratorReconcileSuite() {
  describe('#reconcile()', function reconcileSuite() {

    it('removes dead agents from the registry', async function removesDeadAgents() {
      const orch = setup();
      const agent = fakeAgent({ name: 'dead-0', alive: false, state: 'working' });
      orch.agents.set('dead-0', agent);
      orch._lastActivity.set('dead-0', new Date().toISOString());
      orch._lastPaneHash.set('dead-0', 'abc123');

      const reconciled = await orch.reconcile();

      assert.equal(orch.agents.has('dead-0'), false, 'dead agent should be removed from map');
      assert.equal(orch._lastActivity.has('dead-0'), false, 'activity entry should be cleaned up');
      assert.equal(orch._lastPaneHash.has('dead-0'), false, 'pane hash entry should be cleaned up');
      assert.deepEqual(reconciled, ['dead-0'], 'should return names of reconciled agents');
    });

    it('leaves alive agents untouched', async function leavesAliveAgents() {
      const orch = setup();
      const agent = fakeAgent({ name: 'alive-0', alive: true, state: 'working' });
      orch.agents.set('alive-0', agent);
      orch._lastActivity.set('alive-0', new Date().toISOString());

      const reconciled = await orch.reconcile();

      assert.ok(orch.agents.has('alive-0'), 'alive agent should remain in map');
      assert.deepEqual(reconciled, [], 'should not reconcile alive agents');
    });

    it('skips already-dormant agents', async function skipsDormant() {
      const orch = setup();
      const agent = fakeAgent({ name: 'dormant-0', alive: false, state: 'dormant' });
      orch.agents.set('dormant-0', agent);
      orch._lastActivity.set('dormant-0', new Date().toISOString());

      const reconciled = await orch.reconcile();

      assert.ok(orch.agents.has('dormant-0'), 'dormant agent should remain (handled by stall monitor)');
      assert.deepEqual(reconciled, [], 'should not reconcile dormant agents');
    });

    it('emits removed event for each dead agent', async function emitsRemoved() {
      const orch = setup();
      const agent = fakeAgent({ name: 'dead-0', alive: false, state: 'working' });
      orch.agents.set('dead-0', agent);
      orch._lastActivity.set('dead-0', new Date().toISOString());

      const events = [];
      orch.on('removed', function handler(evt) { events.push(evt); });

      await orch.reconcile();

      assert.equal(events.length, 1);
      assert.equal(events[0].name, 'dead-0');
      assert.equal(events[0].reason, 'reconciled');
    });

    it('adds reconciled agents to _removed set', async function addsToRemoved() {
      const orch = setup();
      const agent = fakeAgent({ name: 'dead-0', alive: false, state: 'working' });
      orch.agents.set('dead-0', agent);

      await orch.reconcile();

      assert.ok(orch._removed.has('dead-0'), 'should mark agent as removed');
    });

    it('releases identity for dead agents', async function releasesIdentity() {
      const orch = setup();
      const identity = orch.identityRegistry.acquire('transformers', 'anthropic');
      const agent = fakeAgent({ name: identity.name, alive: false, state: 'working' });
      agent.identity = identity;
      orch.agents.set(identity.name, agent);

      const activeBefore = orch.identityRegistry.identities.size;
      await orch.reconcile();
      const activeAfter = orch.identityRegistry.identities.size;

      assert.equal(activeAfter, activeBefore - 1, 'should release the identity');
    });

    it('calls stop on dead agents', async function callsStop() {
      const orch = setup();
      const agent = fakeAgent({ name: 'dead-0', alive: false, state: 'working' });
      orch.agents.set('dead-0', agent);

      await orch.reconcile();

      assert.ok(agent.stopped, 'should call stop() on dead agents');
    });

    it('reconciles multiple dead agents in a single sweep', async function multipleDeadAgents() {
      const orch = setup();
      const a1 = fakeAgent({ name: 'dead-a', alive: false, state: 'working' });
      const a2 = fakeAgent({ name: 'dead-b', alive: false, state: 'spawned' });
      const a3 = fakeAgent({ name: 'alive-c', alive: true, state: 'working' });
      orch.agents.set('dead-a', a1);
      orch.agents.set('dead-b', a2);
      orch.agents.set('alive-c', a3);

      const reconciled = await orch.reconcile();

      assert.equal(orch.agents.size, 1, 'only alive agent should remain');
      assert.ok(orch.agents.has('alive-c'), 'alive agent should survive');
      assert.equal(reconciled.length, 2, 'should reconcile two dead agents');
      assert.ok(reconciled.includes('dead-a'));
      assert.ok(reconciled.includes('dead-b'));
    });

    it('treats alive() throwing as a dead agent', async function survivesAliveThrow() {
      const orch = setup();
      const agent = fakeAgent({ name: 'errored-0', alive: true, state: 'working' });
      agent.alive = async function throwing() { throw new Error('tmux gone'); };
      orch.agents.set('errored-0', agent);

      const reconciled = await orch.reconcile();

      assert.equal(orch.agents.has('errored-0'), false, 'agent should be removed when alive() throws');
      assert.deepEqual(reconciled, ['errored-0'], 'should reconcile when alive() throws');
    });

    it('is idempotent when called multiple times', async function idempotent() {
      const orch = setup();
      const agent = fakeAgent({ name: 'dead-0', alive: false, state: 'working' });
      orch.agents.set('dead-0', agent);

      await orch.reconcile();
      assert.equal(orch.agents.size, 0);

      const reconciled = await orch.reconcile();
      assert.deepEqual(reconciled, [], 'second reconcile should be a no-op');
    });

    it('returns empty array when no agents exist', async function noAgents() {
      const orch = setup();
      const reconciled = await orch.reconcile();
      assert.deepEqual(reconciled, []);
    });
  });

  describe('#snapshot()', function snapshotSuite() {
    let tmpHome;

    beforeEach(async function createTmpHome() {
      tmpHome = await mkdtemp(join(tmpdir(), 'loreli-snap-'));
    });

    afterEach(async function cleanTmpHome() {
      if (tmpHome) await rm(tmpHome, { recursive: true, force: true });
    });

    /**
     * @param {object} [overrides]
     * @returns {Orchestrator}
     */
    function snapshotSetup(overrides = {}) {
      const config = new Config();
      const registry = new Registry();
      const backends = new BackendRegistry();

      const orch = new Orchestrator({
        hub: {},
        identityRegistry: registry,
        backendRegistry: backends,
        storage: { home: tmpHome },
        config
      });
      orch.sessionId = overrides.sessionId ?? 'test-session-1';
      return orch;
    }

    it('reconcile writes death snapshot before removing agent', async function reconcileWritesSnapshot() {
      const orch = snapshotSetup();
      const logsDir = join(tmpHome, 'sessions', 'test-session-1', 'logs');
      await mkdir(logsDir, { recursive: true });

      const agent = fakeAgent({ name: 'dead-snap', alive: false, state: 'working', captureOutput: 'FATAL: API key expired\nstack trace here' });
      orch.agents.set('dead-snap', agent);

      await orch.reconcile();

      const content = await readFile(join(logsDir, 'dead-snap.death.log'), 'utf8');
      assert.ok(content.includes('API key expired'), 'death log should contain captured output');
      assert.ok(content.includes('stack trace here'), 'death log should contain full output');
    });

    it('reconcile handles capture failure gracefully', async function reconcileCaptureFailure() {
      const orch = snapshotSetup();
      const logsDir = join(tmpHome, 'sessions', 'test-session-1', 'logs');
      await mkdir(logsDir, { recursive: true });

      const agent = fakeAgent({ name: 'broken-snap', alive: false, state: 'working', captureThrows: true });
      orch.agents.set('broken-snap', agent);

      const reconciled = await orch.reconcile();
      assert.deepEqual(reconciled, ['broken-snap'], 'agent should still be removed even when capture fails');
      assert.equal(orch.agents.has('broken-snap'), false);
    });

    it('kill writes death snapshot before stopping agent', async function killWritesSnapshot() {
      const orch = snapshotSetup();
      const logsDir = join(tmpHome, 'sessions', 'test-session-1', 'logs');
      await mkdir(logsDir, { recursive: true });

      const identity = orch.identityRegistry.acquire('transformers', 'anthropic');
      const agent = fakeAgent({ name: identity.name, alive: true, state: 'working', captureOutput: 'KILLED: budget exceeded' });
      agent.identity = identity;
      orch.agents.set(identity.name, agent);

      await orch.kill(identity.name);

      const content = await readFile(join(logsDir, `${identity.name}.death.log`), 'utf8');
      assert.ok(content.includes('budget exceeded'), 'death log should contain captured output');
    });

    it('snapshot skips silently when sessionId is missing', async function skipsWithoutSession() {
      const orch = snapshotSetup();
      orch.sessionId = null;

      const agent = fakeAgent({ name: 'no-session', alive: false, state: 'working', captureOutput: 'should not write' });
      orch.agents.set('no-session', agent);

      const reconciled = await orch.reconcile();
      assert.deepEqual(reconciled, ['no-session'], 'agent should still be removed');
    });
  });

  describe('monitor + reconcile integration', function monitorIntegration() {
    it('stall monitor removes dead agents immediately via reconcile', async function monitorReconciles() {
      const config = new Config();
      // Use a large stall timeout so tier-based escalation would NOT
      // fire within the test window — only reconcile() should catch it.
      config.merge({ timeouts: { stall: 2000 } });
      const orch = setup();
      orch.cfg = config;
      orch.stallTimeout = 2000;

      const agent = fakeAgent({ name: 'dead-0', alive: false, state: 'working' });
      orch.agents.set('dead-0', agent);
      // Activity is recent — stall tiers would not trigger
      orch._lastActivity.set('dead-0', new Date().toISOString());

      const events = [];
      orch.on('removed', function handler(evt) { events.push(evt); });

      // Monitor interval = min(stallTimeout/2, 60000) = 1000ms
      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 1500); });
      orch.stopMonitor();

      assert.equal(orch.agents.has('dead-0'), false,
        'dead agent should be removed by reconcile during monitor cycle, not waiting for stall timeout');
      assert.ok(events.some(function isReconciled(e) { return e.reason === 'reconciled'; }),
        'should emit removed event with reason "reconciled"');
    });
  });
});
