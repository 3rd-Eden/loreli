/**
 * ActionWorkflow._stale() proof-of-life integration tests.
 *
 * Verifies that foreign claims trigger the proof-of-life protocol
 * instead of being released immediately.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ActionWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';
import { mark, has } from 'loreli/marker';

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
    clientIdentity: {
      name: 'orchestrator',
      provider: 'system',
      proofOfLife(agent) { return `Checking on **${agent}**`; }
    },
    _lastActivity: new Map(),
    activity() {},
    identityRegistry: { pair() { return null; } },
    takenNames: new Set()
  };
}

/**
 * Create a stub hub with controllable comments.
 *
 * @param {object} [opts] - Override return values.
 * @returns {object}
 */
function stubHub(opts = {}) {
  const posted = [];
  const commentsByNumber = opts.comments ?? {};
  return {
    posted,
    issues: async function issues() { return opts.issues ?? []; },
    comments: async function comments(_repo, number) {
      return commentsByNumber[number] ?? [];
    },
    comment: async function comment(repo, number, body) {
      posted.push({ repo, number, body });
    },
    as: function as() {
      return {
        comment: async function comment(repo, number, body) {
          posted.push({ repo, number, body, scoped: true });
        }
      };
    }
  };
}

describe('ActionWorkflow', function actionStaleSuite() {
  describe('#_stale()', function staleSuite() {

    it('returns true for a local agent that is dormant', function localDormant() {
      const orch = stubOrch([
        { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'dormant' }
      ]);
      const wf = new ActionWorkflow(orch, stubHub());
      assert.equal(wf._stale('megatron-0'), true);
    });

    it('returns false for a local agent that is working', function localWorking() {
      const orch = stubOrch([
        { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }
      ]);
      const wf = new ActionWorkflow(orch, stubHub());
      assert.equal(wf._stale('megatron-0'), false);
    });

    it('returns "foreign" for an agent not in the local map', function foreignAgent() {
      const orch = stubOrch([]);
      const wf = new ActionWorkflow(orch, stubHub());
      assert.equal(wf._stale('optimus-0'), 'foreign');
    });
  });

  describe('#_checkForeignClaim()', function foreignClaimSuite() {

    it('skips release when issue has recent activity', async function recentActivity() {
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        comments: {
          5: [{ body: 'working on it', created_at: new Date().toISOString() }]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'active', 'should report active when activity is recent');
      assert.equal(hub.posted.length, 0, 'should not post anything');
    });

    it('posts a proof-of-life request when activity is stale', async function postsRequest() {
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        comments: {
          5: [{ body: 'old work', created_at: new Date(Date.now() - 600000).toISOString() }]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'requested', 'should indicate a request was posted');
      assert.equal(hub.posted.length, 1, 'should post proof-of-life request');
    });

    it('returns "release" when request timed out with no response', async function timedOut() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        comments: {
          5: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs) }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'release', 'should allow release when request timed out');
    });

    it('returns "active" when alive response exists after request', async function aliveResponse() {
      const requestTs = Date.now() - 120000;
      const responseTs = Date.now() - 60000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        comments: {
          5: [
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs) }), created_at: new Date(requestTs).toISOString() },
            { body: mark('alive', { agent: 'optimus-0', ts: String(responseTs), status: 'healthy' }), created_at: new Date(responseTs).toISOString() }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'active', 'should report active when alive response exists');
    });

    it('does not post duplicate request when one already exists and has not timed out', async function noDuplicateRequest() {
      const requestTs = Date.now() - 60000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      const hub = stubHub({
        comments: {
          5: [
            { body: 'old work', created_at: new Date(Date.now() - 600000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs) }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'pending', 'should indicate waiting for response');
      assert.equal(hub.posted.length, 0, 'should not post another request');
    });

    it('posts fresh request when expired proof-of-life is from different orchestrator', async function foreignOrchRequest() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      orch.sessionId = 'sess-B';
      const hub = stubHub({
        comments: {
          5: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'requested', 'should post fresh request instead of evicting');
      const req = hub.posted.find(function isReq(p) { return has(p.body, 'proof-of-life'); });
      assert.ok(req, 'must post a new proof-of-life request');
    });

    it('evicts when own proof-of-life request expires', async function ownOrchExpired() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([], { proofOfLife: { timeout: 300000 } });
      orch.sessionId = 'sess-B';
      const hub = stubHub({
        comments: {
          5: [
            { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() },
            { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(requestTs), orch: 'sess-B' }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);

      const result = await wf._checkForeignClaim('owner/repo', 5, 'optimus-0');
      assert.equal(result, 'release', 'should allow release when own request timed out');
    });
  });

  describe('#claimant() restart marker', function claimantRestartSuite() {

    it('returns null after a restart marker', async function nullAfterRestart() {
      const orch = stubOrch();
      const hub = stubHub({
        comments: {
          10: [
            { body: mark('claim', { agent: 'megatron-0' }) },
            { body: mark('restart', { agent: 'megatron-0' }) }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);
      const result = await wf.claimant('owner/repo', 10);
      assert.equal(result, null, 'restart marker should clear the claim');
    });

    it('returns latest claimant when claim follows restart', async function reclaimAfterRestart() {
      const orch = stubOrch();
      const hub = stubHub({
        comments: {
          10: [
            { body: mark('claim', { agent: 'megatron-0' }) },
            { body: mark('restart', { agent: 'megatron-0' }) },
            { body: mark('claim', { agent: 'soundwave-0' }) }
          ]
        }
      });
      const wf = new ActionWorkflow(orch, hub);
      const result = await wf.claimant('owner/repo', 10);
      assert.equal(result, 'soundwave-0', 'new claim after restart should be the claimant');
    });
  });

  describe('#_dispatch() circuit breaker', function circuitBreakerSuite() {

    it('resets count after restart marker', async function resetAfterRestart() {
      const orch = stubOrch([
        { identity: { name: 'act-0', provider: 'openai', claim() { return 'Claimed'; }, labels() { return ['loreli']; } }, role: 'action', state: 'spawned', send() {}, spawn() {} }
      ]);
      orch.storage = { home: '/tmp/test' };
      orch.activity = function activity() {};

      const hub = stubHub({
        issues: [{ number: 10, title: 'Test', body: '', labels: ['loreli'] }],
        comments: {
          10: [
            { body: mark('claim', { agent: 'old-0' }) },
            { body: mark('release', { agent: 'old-0' }) },
            { body: mark('claim', { agent: 'old-1' }) },
            { body: mark('release', { agent: 'old-1' }) },
            { body: mark('claim', { agent: 'old-2' }) },
            { body: mark('release', { agent: 'old-2' }) },
            { body: mark('restart', { agent: 'old-2' }) }
          ]
        }
      });
      // claimant returns null due to restart → unclaimed
      // circuit breaker counts 0 releases after restart marker

      const wf = new ActionWorkflow(orch, hub);
      // Override claimFirst to always win
      wf.claimFirst = async function claimFirst() { return true; };
      wf.saveTask = async function saveTask() {};
      wf.render = async function render() { return 'prompt'; };

      await wf._dispatch('owner/repo');

      // If the circuit breaker tripped, it would have labeled instead
      // of dispatching. Check that no blocked label was applied.
      const blocked = hub.posted.find(function isBlock(p) {
        return has(p.body, 'circuit-breaker');
      });
      assert.equal(blocked, undefined,
        'circuit breaker should NOT trip — restart marker resets the count');
    });

    it('resets count after own escalation comment', async function resetAfterEscalation() {
      const orch = stubOrch([
        { identity: { name: 'act-0', provider: 'openai', claim() { return 'Claimed'; }, labels() { return ['loreli']; } }, role: 'action', state: 'spawned', send() {}, spawn() {} }
      ]);
      orch.storage = { home: '/tmp/test' };
      orch.activity = function activity() {};

      const hub = stubHub({
        issues: [{ number: 10, title: 'Test', body: '', labels: ['loreli'] }],
        comments: {
          10: [
            { body: mark('claim', { agent: 'old-0' }) },
            { body: mark('release', { agent: 'old-0' }) },
            { body: mark('claim', { agent: 'old-1' }) },
            { body: mark('release', { agent: 'old-1' }) },
            { body: mark('claim', { agent: 'old-2' }) },
            { body: mark('release', { agent: 'old-2' }) },
            { body: mark('circuit-breaker', { releases: '3' }) }
          ]
        }
      });

      const wf = new ActionWorkflow(orch, hub);
      wf.claimFirst = async function claimFirst() { return true; };
      wf.saveTask = async function saveTask() {};
      wf.render = async function render() { return 'prompt'; };

      await wf._dispatch('owner/repo');

      const blocked = hub.posted.find(function isBlock(p) {
        return has(p.body, 'circuit-breaker');
      });
      assert.equal(blocked, undefined,
        'circuit breaker should NOT trip — escalation comment resets the count');
    });

    it('still trips for releases after reset', async function tripsAfterReset() {
      const orch = stubOrch([
        { identity: { name: 'act-0', provider: 'openai', claim() { return 'Claimed'; }, labels() { return ['loreli']; } }, role: 'action', state: 'spawned', send() {}, spawn() {} }
      ]);
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };
      orch.storage = { home: '/tmp/test' };
      orch.activity = function activity() {};

      const hub = stubHub({
        issues: [{ number: 10, title: 'Test', body: '', labels: ['loreli'] }],
        comments: {
          10: [
            { body: mark('circuit-breaker', { releases: '3' }) },
            { body: mark('claim', { agent: 'new-0' }) },
            { body: mark('release', { agent: 'new-0' }) },
            { body: mark('claim', { agent: 'new-1' }) },
            { body: mark('release', { agent: 'new-1' }) },
            { body: mark('claim', { agent: 'new-2' }) },
            { body: mark('release', { agent: 'new-2' }) }
          ]
        }
      });

      hub.ensure = async function ensure() { return []; };
      hub.label = async function label() {};

      const wf = new ActionWorkflow(orch, hub);

      await wf._dispatch('owner/repo');

      const tripped = hub.posted.find(function isCb(p) {
        return has(p.body, 'circuit-breaker');
      });
      assert.ok(tripped,
        'circuit breaker should trip — 3 new releases after the last reset');
    });
  });

  describe('stalled local claim recovery', function stalledLocalSuite() {

    it('treats stalled local working claims as unmet demand and zero effective supply', async function demandStalledLocalClaim() {
      const staleTs = Date.now() - 700000;
      const orch = stubOrch([
        { identity: { name: 'optimus-0', provider: 'openai' }, role: 'action', state: 'working' }
      ]);
      orch.stallTimeout = 600000;
      orch._lastActivity.set('optimus-0', new Date(staleTs).toISOString());

      const hub = stubHub({
        issues: [{ number: 7, title: 'stalled claim', body: '', labels: ['loreli'] }],
        comments: {
          7: [{ body: mark('claim', { agent: 'optimus-0' }) }]
        }
      });

      const wf = new ActionWorkflow(orch, hub);
      const demand = await wf.demand('owner/repo');

      assert.equal(demand.workload, 1,
        'stalled local claim should count as actionable workload');
      assert.equal(demand.supply, 0,
        'stalled local worker should not count as effective supply');
      assert.equal(demand.deficit, 1,
        'deficit should reflect stalled worker replacement need');
    });

    it('releases stalled local claim even when no dormant/spawned workers are available', async function dispatchReleasesStalledLocalClaim() {
      const staleTs = Date.now() - 700000;
      const orch = stubOrch([
        { identity: { name: 'optimus-0', provider: 'openai' }, role: 'action', state: 'working', send() {}, spawn() {} }
      ]);
      orch.stallTimeout = 600000;
      orch._lastActivity.set('optimus-0', new Date(staleTs).toISOString());
      orch.storage = { home: '/tmp/test' };

      const hub = stubHub({
        issues: [{ number: 8, title: 'stalled dispatch', body: '', labels: ['loreli'] }],
        comments: {
          8: [{ body: mark('claim', { agent: 'optimus-0' }) }]
        }
      });

      const wf = new ActionWorkflow(orch, hub);
      await wf._dispatch('owner/repo');

      const release = hub.posted.find(function isRelease(entry) {
        return typeof entry.body === 'string' && has(entry.body, 'release');
      });
      assert.ok(release, 'dispatch should post a release marker for stalled local claims');
    });
  });
});
