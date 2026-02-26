/**
 * ReviewWorkflow.scan() tests.
 *
 * Verifies eviction behavior and reviewer assignment exclusivity.
 * Uses lightweight stubs — no real GitHub API calls or backends.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';
import { side } from 'loreli/identity';

/**
 * Create a minimal orchestrator stub.
 *
 * @param {Array} [agents] - Agent stubs.
 * @param {object} [cfgOverrides] - Config overrides.
 * @returns {object} Orchestrator stub.
 */
function stubOrch(agents = [], cfgOverrides = {}) {
  const agentMap = new Map();
  for (const a of agents) agentMap.set(a.identity?.name ?? a.name, a);

  const config = new Config();
  config.merge(cfgOverrides);

  return {
    agents: agentMap,
    cfg: config,
    stallTimeout: 600000,
    identityRegistry: { pair() { return null; }, opposite() { return { provider: 'openai' }; } },
    takenNames: new Set(),
    _lastActivity: new Map(),
    activity() {}
  };
}

/**
 * Create a minimal hub stub.
 *
 * @param {object} [opts] - Override return values.
 * @returns {object} Hub stub.
 */
function stubHub(opts = {}) {
  return {
    pulls: async function pulls() { return opts.prs ?? []; },
    comments: async function comments() { return opts.comments ?? []; },
    reviews: async function reviews() { return opts.reviews ?? []; }
  };
}

describe('ReviewWorkflow', function reviewScanSuite() {
  describe('#scan() eviction', function evictionSuite() {
    it('evicts tracked PR when reviewer is dormant', async function dormantEviction() {
      const orch = stubOrch([
        { identity: { name: 'jazz-0', provider: 'openai' }, role: 'reviewer', state: 'dormant' }
      ]);

      const wf = new ReviewWorkflow(orch, stubHub({ prs: [] }));

      // Simulate a tracked PR dispatched to jazz-0
      wf._watched.set(42, {
        agent: 'starscream-0',
        reviewer: 'jazz-0',
        rounds: 0,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false,
        'should evict PR when reviewer is dormant');
      assert.equal(wf._evictedRounds.get(42)?.rounds, 0,
        'should preserve round count for evicted PR');
    });

    it('does not evict when reviewer is working', async function workingNotEvicted() {
      const orch = stubOrch([
        { identity: { name: 'jazz-0', provider: 'openai' }, role: 'reviewer', state: 'working' }
      ]);
      orch._lastActivity.set('jazz-0', new Date().toISOString());

      const wf = new ReviewWorkflow(orch, stubHub({ prs: [] }));

      wf._watched.set(42, {
        agent: 'starscream-0',
        reviewer: 'jazz-0',
        rounds: 1,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), true,
        'should NOT evict PR when reviewer is actively working');
    });

    it('preserves round count across eviction for escalation tracking', async function roundsPreserved() {
      const orch = stubOrch([
        { identity: { name: 'jazz-0', provider: 'openai' }, role: 'reviewer', state: 'dormant' }
      ]);

      const wf = new ReviewWorkflow(orch, stubHub({ prs: [] }));

      wf._watched.set(42, {
        agent: 'starscream-0',
        reviewer: 'jazz-0',
        rounds: 3,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._evictedRounds.get(42)?.rounds, 3,
        'should carry over 3 rounds so escalation threshold is eventually reached');
    });
  });

  describe('#scan() reviewer exclusivity', function exclusivitySuite() {
    it('does not assign a reviewer already watching another PR', async function busyReviewerSkipped() {
      const orch = stubOrch([
        { identity: { name: 'act-0', provider: 'openai' }, role: 'action', state: 'working' },
        { identity: { name: 'rev-0', provider: 'anthropic' }, role: 'reviewer', state: 'working' }
      ], { review: { skipRiskAssessment: true } });

      orch.identityRegistry.pair = function pair(identity, candidates) {
        if (!candidates.length) return null;
        const mySide = side(identity.provider);
        return candidates.find(function match(c) {
          return side(c.identity?.provider) !== mySide;
        }) ?? null;
      };

      const hub = stubHub({
        prs: [{ number: 99, head: 'act-0/issue-99', base: 'main', title: 'New PR', body: '' }],
        comments: []
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, { agent: 'act-0', reviewer: 'rev-0', rounds: 0, dispatchedAt: Date.now() });

      const dispatched = await wf.scan('owner/repo');
      assert.equal(dispatched.length, 0,
        'scan() must not assign rev-0 to PR #99 — already reviewing PR #1');
    });
  });
});
