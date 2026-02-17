/**
 * PlannerWorkflow.demand() tests.
 *
 * Verifies the planner demand signal calculation using hydrated state.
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
  return {
    agents: agentMap,
    cfg: config,
    identityRegistry: { pair() { return null; }, opposite() { return { provider: 'openai' }; } },
    takenNames: new Set()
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
  });
});
