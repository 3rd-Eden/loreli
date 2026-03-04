/**
 * ReviewWorkflow.demand() tests.
 *
 * Verifies the reviewer demand signal calculation using hydrated state.
 * Uses lightweight stubs — no real GitHub API calls.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';

/**
 * Create a minimal orchestrator stub.
 *
 * @param {Array<{role: string, state: string}>} [agents] - Agent stubs.
 * @param {object} [cfgOverrides] - Config overrides.
 * @param {string[]} [providers] - Discovered providers for side-capability checks.
 * @returns {object} Orchestrator stub.
 */
function stubOrch(agents = [], cfgOverrides = {}, providers = ['openai', 'anthropic']) {
  const agentMap = new Map();
  for (const a of agents) agentMap.set(a.identity?.name ?? a.name, a);

  const config = new Config();
  config.merge(cfgOverrides);

  const backendRegistry = {
    async discover() {},
    providers: function providersList() { return providers; }
  };

  return {
    agents: agentMap,
    cfg: config,
    backendRegistry,
    identityRegistry: { pair() { return null; }, opposite() { return { provider: 'openai' }; } },
    takenNames: new Set()
  };
}

/**
 * Create a minimal hub stub with configurable open PRs.
 *
 * @param {object[]} prs - Pull request stubs with number, labels, head.
 * @returns {object} Hub stub.
 */
function stubHub(prs = []) {
  return {
    pulls: async function pulls() { return prs; },
    comments: async function comments() { return []; }
  };
}

describe('ReviewWorkflow', function reviewDemandSuite() {
  describe('#demand()', function demandSuite() {
    it('returns zero when no PRs exist', async function noPrs() {
      const wf = new ReviewWorkflow(stubOrch(), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.deepEqual(signal, { workload: 0, supply: 0, deficit: 0, actionProviders: [] });
    });

    it('counts risk-labeled PRs as workload', async function countsRiskLabeled() {
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'agent/issue-1' },
        { number: 2, labels: [{ name: 'loreli:medium-risk' }], head: 'agent/issue-2' },
        { number: 3, labels: [], head: 'agent/issue-3' }
      ];
      const wf = new ReviewWorkflow(stubOrch(), stubHub(prs));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 2, 'only risk-labeled PRs count');
    });

    it('excludes watched PRs from workload', async function excludesWatched() {
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'agent/issue-1' },
        { number: 2, labels: [{ name: 'loreli:low-risk' }], head: 'agent/issue-2' }
      ];
      const wf = new ReviewWorkflow(stubOrch(), stubHub(prs));
      wf._watched.set(1, { reviewer: 'rev-1' });

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'watched PR should be excluded');
    });

    it('excludes completed PRs from workload', async function excludesCompleted() {
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'agent/issue-1' },
        { number: 2, labels: [{ name: 'loreli:low-risk' }], head: 'agent/issue-2' }
      ];
      const wf = new ReviewWorkflow(stubOrch(), stubHub(prs));
      wf._completed.set(2, Date.now());

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'completed PR should be excluded');
    });

    it('excludes critical-risk PRs from workload', async function excludesCritical() {
      const prs = [
        { number: 1, labels: [{ name: 'loreli:critical-risk' }], head: 'agent/issue-1' },
        { number: 2, labels: [{ name: 'loreli:low-risk' }], head: 'agent/issue-2' }
      ];
      const wf = new ReviewWorkflow(stubOrch(), stubHub(prs));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1, 'critical-risk PRs go to HITL, not reviewers');
    });

    it('counts active pair-eligible reviewer agents as supply', async function countsSupply() {
      const agents = [
        { identity: { name: 'rev-1', provider: 'anthropic' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'rev-2', provider: 'anthropic' }, role: 'reviewer', state: 'dormant' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const wf = new ReviewWorkflow(stubOrch(agents), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 1, 'only non-dormant pair-eligible reviewers count');
    });

    it('excludes same-side reviewers from supply', async function sameSideExcluded() {
      const agents = [
        { identity: { name: 'rev-1', provider: 'openai' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'act-1/issue-1' }
      ];
      const wf = new ReviewWorkflow(stubOrch(agents), stubHub(prs));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 0, 'same-side reviewer should not count as supply');
      assert.equal(signal.deficit, 1, 'deficit should reflect the unpair-able reviewer');
    });

    it('counts opposing-side reviewers as supply', async function opposingSideCounted() {
      const agents = [
        { identity: { name: 'rev-1', provider: 'anthropic' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'act-1/issue-1' }
      ];
      const wf = new ReviewWorkflow(stubOrch(agents), stubHub(prs));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 1, 'opposing-side reviewer counts as supply');
      assert.equal(signal.deficit, 0);
    });

    it('counts same-side reviewer as supply in single-side environments', async function sameSideSingleMode() {
      const agents = [
        { identity: { name: 'rev-1', provider: 'openai' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'act-1/issue-1' }
      ];

      const wf = new ReviewWorkflow(
        stubOrch(agents, {}, ['openai']),
        stubHub(prs)
      );
      const signal = await wf.demand('owner/repo');

      assert.equal(signal.supply, 1, 'single-side topology should allow same-side reviewer supply');
      assert.equal(signal.deficit, 0);
    });

    it('computes correct deficit', async function deficit() {
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'a/1' },
        { number: 2, labels: [{ name: 'loreli:low-risk' }], head: 'a/2' },
        { number: 3, labels: [{ name: 'loreli:low-risk' }], head: 'a/3' }
      ];
      const agents = [
        { identity: { name: 'rev-1', provider: 'anthropic' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const wf = new ReviewWorkflow(stubOrch(agents), stubHub(prs));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 2, 'deficit = workload - supply');
    });

    it('skips risk gate when workflows.risk.skip is true', async function skipRisk() {
      const prs = [
        { number: 1, labels: [], head: 'a/1' },
        { number: 2, labels: [], head: 'a/2' }
      ];
      const wf = new ReviewWorkflow(
        stubOrch([], { workflows: { risk: { skip: true } } }),
        stubHub(prs)
      );
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 2, 'all PRs count when risk gate is skipped');
    });

    it('excludes reviewers already assigned in _watched from supply', async function excludesAssigned() {
      const agents = [
        { identity: { name: 'rev-1', provider: 'anthropic' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const prs = [
        { number: 1, labels: [{ name: 'loreli:low-risk' }], head: 'act-1/issue-1' },
        { number: 2, labels: [{ name: 'loreli:low-risk' }], head: 'act-1/issue-2' }
      ];
      const wf = new ReviewWorkflow(stubOrch(agents), stubHub(prs));
      wf._watched.set(1, { reviewer: 'rev-1' });

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 0,
        'reviewer already assigned to a PR must not count as available supply');
      assert.equal(signal.workload, 1,
        'only the unreviewed PR counts as workload');
      assert.equal(signal.deficit, 1,
        'deficit must signal need for a new reviewer');
    });

    it('deficit is never negative', async function nonNegativeDeficit() {
      const agents = [
        { identity: { name: 'rev-1', provider: 'anthropic' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'rev-2', provider: 'anthropic' }, role: 'reviewer', state: 'working' },
        { identity: { name: 'act-1', provider: 'openai' }, role: 'action', state: 'working' }
      ];
      const wf = new ReviewWorkflow(stubOrch(agents), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 0, 'clamped to zero');
    });
  });
});
