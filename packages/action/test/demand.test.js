/**
 * ActionWorkflow.demand() tests.
 *
 * Verifies the action demand signal calculation.
 * Uses lightweight stubs — no real GitHub API calls.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ActionWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';
import { mark } from 'loreli/marker';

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
 * Create a hub stub with configurable issues and comments.
 *
 * @param {object[]} issues - Issue stubs with number and labels.
 * @param {Map<number, object[]>} [commentMap] - Comments by issue number.
 * @returns {object} Hub stub.
 */
function stubHub(issues = [], commentMap = new Map()) {
  return {
    issues: async function stubIssues() { return issues; },
    comments: async function stubComments(repo, number) {
      return commentMap.get(number) ?? [];
    }
  };
}

describe('ActionWorkflow', function actionDemandSuite() {
  describe('#demand()', function demandSuite() {
    it('returns zero when no issues exist', async function noIssues() {
      const wf = new ActionWorkflow(stubOrch(), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.deepEqual(signal, { workload: 0, supply: 0, deficit: 0 });
    });

    it('counts unclaimed loreli issues as workload', async function countsUnclaimed() {
      const issues = [
        { number: 1, labels: ['loreli'] },
        { number: 2, labels: ['loreli'] }
      ];
      const wf = new ActionWorkflow(stubOrch(), stubHub(issues));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 2);
    });

    it('excludes claimed issues from workload', async function excludesClaimed() {
      const claimMarker = mark('claim', { agent: 'agent-1' });
      const issues = [
        { number: 1, labels: ['loreli'] },
        { number: 2, labels: ['loreli'] }
      ];
      const comments = new Map();
      comments.set(1, [{ body: claimMarker, author: 'agent-1' }]);

      const wf = new ActionWorkflow(stubOrch(), stubHub(issues, comments));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'claimed issue should not count');
    });

    it('counts active action agents as supply', async function countsSupply() {
      const agents = [
        { identity: { name: 'act-1' }, role: 'action', state: 'working' },
        { identity: { name: 'act-2' }, role: 'action', state: 'dormant' },
        { identity: { name: 'rev-1' }, role: 'reviewer', state: 'working' }
      ];
      const wf = new ActionWorkflow(stubOrch(agents), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 1, 'only non-dormant action agents count');
    });

    it('computes deficit correctly', async function deficit() {
      const issues = [
        { number: 1, labels: ['loreli'] },
        { number: 2, labels: ['loreli'] },
        { number: 3, labels: ['loreli'] }
      ];
      const agents = [
        { identity: { name: 'act-1' }, role: 'action', state: 'working' }
      ];
      const wf = new ActionWorkflow(stubOrch(agents), stubHub(issues));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 2, 'deficit = 3 unclaimed - 1 active');
    });

    it('deficit is never negative', async function nonNegative() {
      const agents = [
        { identity: { name: 'act-1' }, role: 'action', state: 'working' },
        { identity: { name: 'act-2' }, role: 'action', state: 'working' }
      ];
      const wf = new ActionWorkflow(stubOrch(agents), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 0);
    });
  });
});
