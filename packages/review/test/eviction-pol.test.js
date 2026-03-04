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

describe('ReviewWorkflow', function reviewEvictionPolSuite() {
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
      assert.equal(wf._evictedRounds.get(42)?.rounds, 1,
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
      const orch = stubOrch([], { workflows: { risk: { skip: true } } });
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
      const orch = stubOrch([], { workflows: { risk: { skip: true } } });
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
      const orch = stubOrch([], { workflows: { risk: { skip: true } } });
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

  describe('#forward() dead action agent restart', function forwardRestartSuite() {

    it('closes PR and posts restart marker when action agent is missing', async function closesAndRestarts() {
      const orch = stubOrch();
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      orch.agents = new Map();
      orch.kill = async function kill() {};

      const closedPulls = [];
      const hub = stubHub({
        prs: [],
        comments: {},
        reviews: [
          { id: 1, state: 'CHANGES_REQUESTED', author: 'rev-0', body: 'Fix this', submitted: new Date().toISOString() }
        ]
      });
      hub.pull = async function pull() { return { number: 5, head: 'megatron-0/issue-3' }; };
      hub.closePull = async function closePull(_repo, num) { closedPulls.push(num); };
      hub.unlabel = async function unlabel() {};

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(5, {
        agent: 'megatron-0',
        reviewer: 'rev-0',
        rounds: 0
      });

      await wf.forward('owner/repo');

      assert.ok(closedPulls.includes(5), 'must close the PR');
      assert.equal(wf._watched.has(5), false, 'must remove from _watched');
      assert.equal(wf._completed.has(5), true, 'must add to _completed');

      const restartComment = hub.posted.find(function isRestart(p) {
        return has(p.body, 'restart');
      });
      assert.ok(restartComment, 'must post restart marker on the linked issue');
      assert.equal(restartComment.number, 3, 'restart marker must be on the linked issue');

      const data = parse(restartComment.body, 'restart');
      assert.equal(data.agent, 'megatron-0', 'restart marker must name the dead agent');
    });

    it('extracts issue number from PR branch name', async function extractsIssueNum() {
      const orch = stubOrch();
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      orch.agents = new Map();
      orch.kill = async function kill() {};

      const hub = stubHub({
        prs: [],
        comments: {},
        reviews: [
          { id: 1, state: 'CHANGES_REQUESTED', author: 'rev-0', body: 'Fix', submitted: new Date().toISOString() }
        ]
      });
      hub.pull = async function pull() { return { number: 8, head: 'soundwave-0/issue-42' }; };
      hub.closePull = async function closePull() {};
      hub.unlabel = async function unlabel() {};

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(8, { agent: 'soundwave-0', reviewer: 'rev-0', rounds: 0 });

      await wf.forward('owner/repo');

      const restartComment = hub.posted.find(function isRestart(p) {
        return has(p.body, 'restart');
      });
      assert.ok(restartComment, 'must post restart marker');
      assert.equal(restartComment.number, 42, 'must extract correct issue number from branch');
    });

    it('removes loreli:blocked label from issue on restart', async function removesBlockedLabel() {
      const orch = stubOrch();
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      orch.agents = new Map();
      orch.kill = async function kill() {};

      const unlabeled = [];
      const hub = stubHub({
        prs: [],
        comments: {},
        reviews: [
          { id: 1, state: 'CHANGES_REQUESTED', author: 'rev-0', body: 'Fix', submitted: new Date().toISOString() }
        ]
      });
      hub.pull = async function pull() { return { number: 5, head: 'act-0/issue-7' }; };
      hub.closePull = async function closePull() {};
      hub.unlabel = async function unlabel(_repo, num, label) {
        unlabeled.push({ number: num, label });
      };

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(5, { agent: 'act-0', reviewer: 'rev-0', rounds: 0 });

      await wf.forward('owner/repo');

      const blocked = unlabeled.find(function isBlocked(u) {
        return u.number === 7 && u.label === 'loreli:blocked';
      });
      const attention = unlabeled.find(function isAttention(u) {
        return u.number === 7 && u.label === 'loreli:needs-attention';
      });
      assert.ok(blocked, 'must remove loreli:blocked from the issue');
      assert.ok(attention, 'must remove loreli:needs-attention from the issue');
    });

    it('does not crash when closePull fails', async function closePullFails() {
      const orch = stubOrch();
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      orch.agents = new Map();
      orch.kill = async function kill() {};

      const hub = stubHub({
        prs: [],
        comments: {},
        reviews: [
          { id: 1, state: 'CHANGES_REQUESTED', author: 'rev-0', body: 'Fix', submitted: new Date().toISOString() }
        ]
      });
      hub.pull = async function pull() { return { number: 5, head: 'act-0/issue-7' }; };
      hub.closePull = async function closePull() { throw new Error('API error'); };
      hub.unlabel = async function unlabel() {};

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(5, { agent: 'act-0', reviewer: 'rev-0', rounds: 0 });

      // Should not throw
      await wf.forward('owner/repo');

      assert.equal(wf._watched.has(5), false, 'must still clean up after closePull failure');
    });

    it('does not restart when action agent exists', async function noRestartWhenAlive() {
      const orch = stubOrch([
        { identity: { name: 'act-0', provider: 'openai' }, role: 'action', state: 'working' }
      ]);

      const closedPulls = [];
      const hub = stubHub({
        prs: [],
        comments: {},
        reviews: [
          { id: 1, state: 'CHANGES_REQUESTED', author: 'rev-0', body: 'Fix', submitted: new Date().toISOString() }
        ]
      });
      hub.closePull = async function closePull(_repo, num) { closedPulls.push(num); };

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(5, { agent: 'act-0', reviewer: 'rev-0', rounds: 0 });
      // Override renderFrom/send to avoid template loading
      wf.renderFrom = async function renderFrom() { return 'prompt'; };
      orch.agents.get('act-0').send = async function send() {};

      await wf.forward('owner/repo');

      assert.equal(closedPulls.length, 0, 'must NOT close PR when agent is alive');
      assert.equal(wf._watched.has(5), true, 'must keep tracking when agent is alive');
    });

    it('kills the reviewer when restarting', async function killsReviewer() {
      const orch = stubOrch();
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      orch.agents = new Map([
        ['rev-0', { identity: { name: 'rev-0', provider: 'openai' }, role: 'reviewer', state: 'working' }]
      ]);

      const killed = [];
      orch.kill = async function kill(name) { killed.push(name); };

      const hub = stubHub({
        prs: [],
        comments: {},
        reviews: [
          { id: 1, state: 'CHANGES_REQUESTED', author: 'rev-0', body: 'Fix', submitted: new Date().toISOString() }
        ]
      });
      hub.pull = async function pull() { return { number: 5, head: 'act-0/issue-7' }; };
      hub.closePull = async function closePull() {};
      hub.unlabel = async function unlabel() {};

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(5, { agent: 'dead-0', reviewer: 'rev-0', rounds: 0 });

      await wf.forward('owner/repo');

      assert.ok(killed.includes('rev-0'), 'must kill the reviewer on restart');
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
