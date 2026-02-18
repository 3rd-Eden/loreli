/**
 * ReviewWorkflow eviction proof-of-life gating tests.
 *
 * Verifies that scan() does not evict foreign reviewer assignments
 * until the proof-of-life protocol confirms they are abandoned.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';
import { mark, has, parse } from 'loreli/marker';

/**
 * Create a minimal orchestrator stub.
 *
 * @param {Array} [agents] - Agent stubs.
 * @param {object} [cfgOverrides] - Config overrides.
 * @returns {object}
 */
function stubOrch(agents = [], cfgOverrides = {}) {
  const agentMap = new Map();
  for (const a of agents) agentMap.set(a.identity.name, a);

  const config = new Config();
  config.merge(cfgOverrides);

  return {
    agents: agentMap,
    cfg: config,
    stallTimeout: 600000,
    identityRegistry: { pair() { return null; } },
    takenNames: new Set(),
    _lastActivity: new Map(),
    activity() {}
  };
}

/**
 * Create a stub hub.
 *
 * @param {object} [opts] - Override return values.
 * @returns {object}
 */
function stubHub(opts = {}) {
  const posted = [];
  const commentsByNumber = opts.comments ?? {};
  return {
    posted,
    pulls: async function pulls() { return opts.prs ?? []; },
    comments: async function comments(_repo, number) {
      return commentsByNumber[number] ?? [];
    },
    comment: async function comment(repo, number, body) {
      posted.push({ repo, number, body });
    },
    reviews: async function reviews() { return opts.reviews ?? []; },
    as: function as() {
      return {
        comment: async function comment(repo, number, body) {
          posted.push({ repo, number, body, scoped: true });
        }
      };
    }
  };
}

describe('ReviewWorkflow', { concurrency: 1 }, function reviewEvictionPolSuite() {
  describe('#scan() proof-of-life eviction gating', function polEvictionSuite() {

    it('does not immediately evict when reviewer is foreign with recent activity', async function foreignWithActivity() {
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        prs: [],
        comments: {
          42: [{ body: 'reviewing now', created_at: new Date().toISOString() }]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'optimus-0',
        rounds: 0,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), true,
        'should NOT evict — reviewer is foreign but has recent activity');
    });

    it('evicts foreign reviewer after proof-of-life request times out', async function foreignTimedOut() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs) }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'optimus-0',
        rounds: 1,
        dispatchedAt: Date.now() - 900000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false,
        'should evict — proof-of-life request timed out with no response');
      assert.equal(wf._evictedRounds.get(42), 1,
        'should preserve round count across eviction');
    });

    it('keeps foreign reviewer when alive response exists', async function foreignAlive() {
      const requestTs = Date.now() - 120000;
      const responseTs = Date.now() - 60000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs) }), created_at: new Date(requestTs).toISOString() },
            { body: mark('alive', { agent: 'optimus-0', ts: String(responseTs), status: 'healthy' }), created_at: new Date(responseTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'optimus-0',
        rounds: 0,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), true,
        'should NOT evict — alive response confirms reviewer is active');
    });

    it('still immediately evicts local dormant reviewers', async function localDormant() {
      const orch = stubOrch([
        { identity: { name: 'ratchet-0', provider: 'anthropic' }, role: 'reviewer', state: 'dormant' }
      ]);

      const wf = new ReviewWorkflow(orch, stubHub({ prs: [] }));
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'ratchet-0',
        rounds: 0,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false,
        'should immediately evict local dormant reviewer');
    });

    it('posts review-release marker when evicting foreign reviewer after expired proof-of-life', async function releaseComment() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs) }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'optimus-0',
        rounds: 0,
        dispatchedAt: Date.now() - 900000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false, 'should evict');
      const release = hub.posted.find(function isRelease(p) {
        return p.number === 42 && has(p.body, 'review-release');
      });
      assert.ok(release, 'must post review-release marker on eviction');
      assert.equal(release.scoped, true, 'release comment must be scoped via hub.as()');
      const data = parse(release.body, 'review-release');
      assert.equal(data.agent, 'optimus-0', 'release marker must name the evicted reviewer');
    });

    it('posts review-release marker when evicting local dormant reviewer', async function dormantRelease() {
      const orch = stubOrch([
        { identity: { name: 'ratchet-0', provider: 'anthropic' }, role: 'reviewer', state: 'dormant' }
      ]);
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      const hub = stubHub({ prs: [] });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'ratchet-0',
        rounds: 0,
        dispatchedAt: Date.now() - 5000
      });

      await wf.scan('owner/repo');

      const release = hub.posted.find(function isRelease(p) {
        return p.number === 42 && has(p.body, 'review-release');
      });
      assert.ok(release, 'must post review-release for dormant eviction');
    });

    it('posts fresh request when expired proof-of-life is from different orchestrator', async function foreignOrchRequest() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      orch.sessionId = 'sess-B';
      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'optimus-0',
        rounds: 0,
        dispatchedAt: Date.now() - 900000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), true,
        'should NOT evict — expired request is from a different orchestrator, must post own first');
      const request = hub.posted.find(function isReq(p) {
        return p.number === 42 && has(p.body, 'proof-of-life');
      });
      assert.ok(request, 'must post a fresh proof-of-life request from current orchestrator');
    });

    it('evicts when own proof-of-life request expires', async function ownOrchExpired() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      orch.sessionId = 'sess-B';
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs), orch: 'sess-B' }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'optimus-0',
        rounds: 0,
        dispatchedAt: Date.now() - 900000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false,
        'should evict — own proof-of-life request timed out with no response');
    });
  });

  describe('#scan() re-claim after release', function scanReclaimSuite() {

    it('allows re-claim when review-claim has a matching review-release', async function reclaimReleased() {
      const orch = stubOrch([], { review: { skipRiskAssessment: true } });
      orch.agents = new Map();

      const hub = stubHub({
        prs: [{ number: 7, head: 'act-0/issue-3', labels: ['loreli:anthropic'] }],
        comments: {
          7: [
            { body: mark('review-claim', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 600000).toISOString() },
            { body: mark('review-release', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 300000).toISOString() }
          ]
        },
        reviews: []
      });

      const wf = new ReviewWorkflow(orch, hub);

      // Track whether scan reached the dispatch stage (past claim check)
      let reachedDispatch = false;
      const origPair = wf.pair.bind(wf);
      wf.pair = function trackPair(identity, reviewers) {
        reachedDispatch = true;
        return null;
      };
      await wf.scan('owner/repo');

      assert.equal(reachedDispatch, true,
        'should NOT skip — claim was released, PR reached dispatch stage');
    });

    it('skips PR when review-claim exists with no matching release', async function skipActiveClaim() {
      const orch = stubOrch([], { review: { skipRiskAssessment: true } });
      const hub = stubHub({
        prs: [{ number: 7, head: 'act-0/issue-3', labels: ['loreli:anthropic'] }],
        comments: {
          7: [
            { body: mark('review-claim', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 600000).toISOString() }
          ]
        },
        reviews: []
      });

      const wf = new ReviewWorkflow(orch, hub);
      let reachedDispatch = false;
      wf.pair = function trackPair() { reachedDispatch = true; return null; };
      await wf.scan('owner/repo');

      assert.equal(reachedDispatch, false,
        'should skip — active claim with no release');
    });

    it('skips PR when review-release is for a different agent than the claimer', async function skipWrongRelease() {
      const orch = stubOrch([], { review: { skipRiskAssessment: true } });
      const hub = stubHub({
        prs: [{ number: 7, head: 'act-0/issue-3', labels: ['loreli:anthropic'] }],
        comments: {
          7: [
            { body: mark('review-claim', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 600000).toISOString() },
            { body: mark('review-release', { agent: 'ratchet-0' }), created_at: new Date(Date.now() - 300000).toISOString() }
          ]
        },
        reviews: []
      });

      const wf = new ReviewWorkflow(orch, hub);
      let reachedDispatch = false;
      wf.pair = function trackPair() { reachedDispatch = true; return null; };
      await wf.scan('owner/repo');

      assert.equal(reachedDispatch, false,
        'should skip — release is for a different agent, claim is still active');
    });
  });

  describe('#hydrate() released claims', function hydrateReleaseSuite() {

    it('skips PRs that have a review-release marker after the review-claim', async function skipReleased() {
      const orch = stubOrch();
      const hub = stubHub({
        prs: [{ number: 10, head: 'act-0/fix-stuff', labels: [] }],
        comments: {
          10: [
            { body: mark('review-claim', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 600000).toISOString() },
            { body: mark('review-release', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 300000).toISOString() }
          ]
        },
        reviews: []
      });

      const wf = new ReviewWorkflow(orch, hub);
      await wf.hydrate('owner/repo');

      assert.equal(wf._watched.has(10), false,
        'should NOT hydrate a PR whose claim was released');
    });

    it('hydrates PRs that have a review-claim but no review-release', async function hydrateActive() {
      const orch = stubOrch();
      const hub = stubHub({
        prs: [{ number: 10, head: 'act-0/fix-stuff', labels: [] }],
        comments: {
          10: [
            { body: mark('review-claim', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 600000).toISOString() }
          ]
        },
        reviews: []
      });

      const wf = new ReviewWorkflow(orch, hub);
      await wf.hydrate('owner/repo');

      assert.equal(wf._watched.has(10), true,
        'should hydrate a PR with an active review-claim');
      assert.equal(wf._watched.get(10).reviewer, 'optimus-0');
    });

    it('does not skip when review-release is for a different agent', async function releaseWrongAgent() {
      const orch = stubOrch();
      const hub = stubHub({
        prs: [{ number: 10, head: 'act-0/fix-stuff', labels: [] }],
        comments: {
          10: [
            { body: mark('review-claim', { agent: 'optimus-0' }), created_at: new Date(Date.now() - 600000).toISOString() },
            { body: mark('review-release', { agent: 'ratchet-0' }), created_at: new Date(Date.now() - 300000).toISOString() }
          ]
        },
        reviews: []
      });

      const wf = new ReviewWorkflow(orch, hub);
      await wf.hydrate('owner/repo');

      assert.equal(wf._watched.has(10), true,
        'should hydrate — release is for a different agent');
    });
  });
});
