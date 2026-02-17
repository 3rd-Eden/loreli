/**
 * RiskWorkflow.demand() tests.
 *
 * Verifies the risk demand signal calculation using hydrated state.
 * Uses lightweight stubs — no real GitHub API calls.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RiskWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';

/**
 * Create a minimal orchestrator stub.
 *
 * @param {object} [cfgOverrides] - Config overrides.
 * @returns {object} Orchestrator stub.
 */
function stubOrch(cfgOverrides = {}) {
  const config = new Config();
  config.merge(cfgOverrides);
  return {
    agents: new Map(),
    cfg: config,
    identityRegistry: { pair() { return null; }, opposite() { return { provider: 'openai' }; } },
    takenNames: new Set()
  };
}

/**
 * Create a minimal hub stub.
 *
 * @param {object[]} prs - Pull request stubs.
 * @returns {object} Hub stub.
 */
function stubHub(prs = []) {
  return {
    pulls: async function pulls() { return prs; },
    comments: async function comments() { return []; }
  };
}

describe('RiskWorkflow', function riskDemandSuite() {
  describe('#demand()', function demandSuite() {
    it('returns zero when risk assessment is skipped', async function skipRisk() {
      const wf = new RiskWorkflow(
        stubOrch({ review: { skipRiskAssessment: true } }),
        stubHub([{ number: 1, labels: [], head: 'a/1' }])
      );
      const signal = await wf.demand('owner/repo');
      assert.deepEqual(signal, { workload: 0, supply: 0, deficit: 0 });
    });

    it('returns zero when no PRs exist', async function noPrs() {
      const wf = new RiskWorkflow(stubOrch(), stubHub([]));
      const signal = await wf.demand('owner/repo');
      assert.deepEqual(signal, { workload: 0, supply: 0, deficit: 0 });
    });

    it('counts PRs without risk labels as workload', async function countsUnlabeled() {
      const prs = [
        { number: 1, labels: [], head: 'a/1' },
        { number: 2, labels: [{ name: 'loreli:low-risk' }], head: 'a/2' },
        { number: 3, labels: [], head: 'a/3' }
      ];
      const wf = new RiskWorkflow(stubOrch(), stubHub(prs));
      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 2, 'only unlabeled PRs need assessment');
    });

    it('excludes PRs already being assessed', async function excludesAssessing() {
      const prs = [
        { number: 1, labels: [], head: 'a/1' },
        { number: 2, labels: [], head: 'a/2' }
      ];
      const wf = new RiskWorkflow(stubOrch(), stubHub(prs));
      wf._assessing.set(1, { riskAgent: 'agent-1', dispatchedAt: Date.now() });

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1);
    });

    it('excludes PRs already assessed', async function excludesAssessed() {
      const prs = [
        { number: 1, labels: [], head: 'a/1' },
        { number: 2, labels: [], head: 'a/2' }
      ];
      const wf = new RiskWorkflow(stubOrch(), stubHub(prs));
      wf._assessed.add(2);

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.workload, 1);
    });

    it('uses _assessing size as supply', async function assessingAsSupply() {
      const prs = [
        { number: 1, labels: [], head: 'a/1' },
        { number: 2, labels: [], head: 'a/2' },
        { number: 3, labels: [], head: 'a/3' }
      ];
      const wf = new RiskWorkflow(stubOrch(), stubHub(prs));
      wf._assessing.set(1, { riskAgent: 'agent-1', dispatchedAt: Date.now() });

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.supply, 1, '_assessing.size is the supply');
      assert.equal(signal.deficit, 1, 'deficit = workload(2) - supply(1)');
    });

    it('deficit is never negative', async function nonNegative() {
      const wf = new RiskWorkflow(stubOrch(), stubHub([]));
      wf._assessing.set(1, { riskAgent: 'agent-1', dispatchedAt: Date.now() });

      const signal = await wf.demand('owner/repo');
      assert.equal(signal.deficit, 0);
    });
  });
});
