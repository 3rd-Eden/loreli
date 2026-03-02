/**
 * PlannerWorkflow.demand() and recover() tests.
 *
 * Verifies the planner demand signal calculation and objective
 * re-dispatch recovery using hydrated state.
 * Uses lightweight stubs — no real GitHub API calls.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PlannerWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';

/**
 * Create a minimal orchestrator stub.
 *
 * @param {Array<{role: string, state: string, identity: object}>} [agents] - Agents.
 * @returns {object} Orchestrator stub.
 */
function stubOrch(agents = []) {
  const agentMap = new Map();
  for (const a of agents) agentMap.set(a.identity.name, a);

  const config = new Config();
  const killed = [];
  return {
    agents: agentMap,
    cfg: config,
    identityRegistry: { pair() { return null; }, opposite() { return { provider: 'openai' }; } },
    takenNames: new Set(),
    killed,
    activity() {},
    async kill(name) { killed.push(name); }
  };
}

/**
 * Create a fake planner agent that records dispatched prompts.
 *
 * @param {string} name - Agent identity name.
 * @param {string} [state] - Initial state.
 * @returns {object} Fake planner agent with sent() history.
 */
function fakePlanner(name, state = 'spawned') {
  const sent = [];
  return {
    identity: {
      name,
      provider: 'anthropic',
      faction: 'autobots',
      model: 'claude-4-opus',
      labels() { return ['loreli:planner']; }
    },
    role: 'planner',
    state,
    sent,
    async send(prompt) { sent.push(prompt); }
  };
}

/**
 * Create a hub stub with configurable discussions.
 *
 * @param {object[]} discussions - Discussion stubs with number, closed, labels.
 * @returns {object} Hub stub.
 */
function stubHub(discussions = []) {
  return {
    discussions: async function stubDiscussions() { return discussions; },
    comments: async function comments() { return []; }
  };
}

describe('PlannerWorkflow', function plannerDemandSuite() {
  describe('#demand()', function demandSuite() {
    it('returns zero when no categoryId is set', async function noCategoryId() {
      const wf = new PlannerWorkflow(stubOrch(), stubHub([{ number: 1, closed: false }]));
      // categoryId defaults to null
      const signal = await wf.demand('owner/repo');
      assert.deepEqual(signal, { workload: 0, supply: 0, deficit: 0 });
    });

    it('returns workload=1 when open discussions exist', async function openDiscussions() {
      const wf = new PlannerWorkflow(stubOrch(), stubHub([
        { number: 1, closed: false },
        { number: 2, closed: false }
      ]));
      wf.categoryId = 'cat-123';
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'planner workload is binary (0 or 1)');
    });

    it('returns zero workload when all discussions are closed', async function allClosed() {
      const wf = new PlannerWorkflow(stubOrch(), stubHub([
        { number: 1, closed: true },
        { number: 2, closed: true }
      ]));
      wf.categoryId = 'cat-123';
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 0);
    });

    it('counts active planner agents as supply', async function countsSupply() {
      const agents = [
        { identity: { name: 'plan-1' }, role: 'planner', state: 'working' },
        { identity: { name: 'plan-2' }, role: 'planner', state: 'dormant' }
      ];
      const wf = new PlannerWorkflow(stubOrch(agents), stubHub([{ number: 1, closed: false }]));
      wf.categoryId = 'cat-123';
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 1, 'only non-dormant planners count');
    });

    it('reports deficit when no planner is active', async function deficitWhenNone() {
      const wf = new PlannerWorkflow(stubOrch(), stubHub([{ number: 1, closed: false }]));
      wf.categoryId = 'cat-123';
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 1);
    });

    it('reports zero deficit when planner is active', async function noDeficit() {
      const agents = [
        { identity: { name: 'plan-1' }, role: 'planner', state: 'working' }
      ];
      const wf = new PlannerWorkflow(stubOrch(agents), stubHub([{ number: 1, closed: false }]));
      wf.categoryId = 'cat-123';
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 0);
    });

    it('reports workload=1 when objective is pending but no discussions exist', async function pendingObjective() {
      const wf = new PlannerWorkflow(stubOrch(), stubHub([]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1,
        'pending objective with no discussions should count as workload');
      assert.equal(signal.deficit, 1,
        'no active planner for pending objective should produce a deficit');
    });

    it('does not count pending objective when discussions already exist', async function objectiveWithDiscussions() {
      const agents = [
        { identity: { name: 'plan-1' }, role: 'planner', state: 'working' }
      ];
      const wf = new PlannerWorkflow(stubOrch(agents), stubHub([{ number: 1, closed: false }]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'workload stays 1 (binary)');
      assert.equal(signal.deficit, 0,
        'active planner working on existing discussion covers the objective');
    });

    it('does not count pending objective when planner is dormant but discussions exist', async function dormantWithDiscussions() {
      const agents = [
        { identity: { name: 'plan-1' }, role: 'planner', state: 'dormant' }
      ];
      const wf = new PlannerWorkflow(stubOrch(agents), stubHub([{ number: 1, closed: false }]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'open discussions still need a planner');
      assert.equal(signal.supply, 0, 'dormant planner does not count');
      assert.equal(signal.deficit, 1, 'need a replacement planner');
    });

    it('treats stale pending planners as zero supply', async function stalePendingPlanner() {
      const agents = [
        { identity: { name: 'plan-1' }, role: 'planner', state: 'working' }
      ];
      const wf = new PlannerWorkflow(stubOrch(agents), stubHub([]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';
      wf._dispatched = new Set(['plan-1']);
      wf._dispatchedAt = new Map([['plan-1', Date.now() - 10 * 60 * 1000]]);

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'objective is still pending');
      assert.equal(signal.supply, 0, 'stale dispatched planner should not block replacement');
      assert.equal(signal.deficit, 1, 'scale should spawn a replacement planner');
    });
  });

  describe('#recover()', function recoverSuite() {
    it('re-dispatches objective to new planner when no discussions exist', async function redispatches() {
      const planner = fakePlanner('grimlock-0');
      const orch = stubOrch([planner]);
      const wf = new PlannerWorkflow(orch, stubHub([]));
      wf.categoryId = 'cat-123';
      wf.repositoryId = 'repo-node-123';
      wf.objective = 'Create user authentication system';
      wf._dispatched = new Set(['optimus-0']);

      await wf.recover('owner/repo');

      assert.equal(planner.sent.length, 1,
        'new planner should receive the objective');
      assert.ok(planner.sent[0].includes('Create user authentication system'),
        'dispatched prompt should contain the objective');
      assert.ok(wf._dispatched.has('grimlock-0'),
        'new planner should be marked as dispatched');
    });

    it('skips recovery when discussions already exist', async function skipsWithDiscussions() {
      const planner = fakePlanner('grimlock-0');
      const orch = stubOrch([planner]);
      const wf = new PlannerWorkflow(orch, stubHub([{ number: 1, closed: false }]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';
      wf._dispatched = new Set(['optimus-0']);

      await wf.recover('owner/repo');

      assert.equal(planner.sent.length, 0,
        'should not re-dispatch when discussions exist');
    });

    it('skips recovery when no objective is set', async function skipsNoObjective() {
      const planner = fakePlanner('grimlock-0');
      const orch = stubOrch([planner]);
      const wf = new PlannerWorkflow(orch, stubHub([]));
      wf.categoryId = 'cat-123';

      await wf.recover('owner/repo');

      assert.equal(planner.sent.length, 0,
        'should not dispatch when no objective is pending');
    });

    it('skips already-dispatched planners', async function skipsAlreadyDispatched() {
      const planner = fakePlanner('grimlock-0');
      const orch = stubOrch([planner]);
      const wf = new PlannerWorkflow(orch, stubHub([]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';
      wf._dispatched = new Set(['grimlock-0']);

      await wf.recover('owner/repo');

      assert.equal(planner.sent.length, 0,
        'should not re-dispatch to already-dispatched planner');
    });

    it('skips dormant planners', async function skipsDormant() {
      const planner = fakePlanner('grimlock-0', 'dormant');
      const orch = stubOrch([planner]);
      const wf = new PlannerWorkflow(orch, stubHub([]));
      wf.categoryId = 'cat-123';
      wf.objective = 'Create user authentication system';

      await wf.recover('owner/repo');

      assert.equal(planner.sent.length, 0,
        'should not dispatch to dormant planner');
    });

    it('is registered in the reactor handler map', function reactorRegistration() {
      const orch = stubOrch();
      const wf = new PlannerWorkflow(orch, stubHub([]));
      const handlers = wf.reactor();
      assert.ok('planner-recover' in handlers,
        'reactor should include planner-recover handler');
    });

    it('kills stale dispatched planners before re-dispatching', async function killStaleDispatchedPlanner() {
      const stale = fakePlanner('optimus-0');
      const fresh = fakePlanner('grimlock-0');
      const orch = stubOrch([stale, fresh]);
      const wf = new PlannerWorkflow(orch, stubHub([]));
      wf.categoryId = 'cat-123';
      wf.repositoryId = 'repo-node-123';
      wf.objective = 'Create user authentication system';
      wf._dispatched = new Set(['optimus-0']);
      wf._dispatchedAt = new Map([['optimus-0', Date.now() - 10 * 60 * 1000]]);

      await wf.recover('owner/repo');

      assert.deepEqual(orch.killed, ['optimus-0'],
        'stale planner should be terminated so scale can replace it cleanly');
      assert.equal(fresh.sent.length, 1,
        'new planner should receive the objective');
      assert.ok(wf._dispatched.has('grimlock-0'),
        'fresh planner should be tracked as dispatched');
      assert.equal(wf._dispatched.has('optimus-0'), false,
        'stale planner should be removed from dispatched tracking');
      assert.equal(wf._dispatchedAt.has('optimus-0'), false,
        'stale planner dispatch timestamp should be cleared');
      assert.ok(wf._dispatchedAt.has('grimlock-0'),
        'fresh planner dispatch timestamp should be recorded');
    });
  });
});
