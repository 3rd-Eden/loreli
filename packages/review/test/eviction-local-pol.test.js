/**
 * ReviewWorkflow local idle eviction — unified proof-of-life gate tests.
 *
 * Verifies that scan() routes local idle agents through the PoL
 * protocol instead of evicting directly based on _lastActivity.
 * This eliminates the competing eviction systems bug.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewWorkflow } from '../src/index.js';
import { Config } from 'loreli/config';
import { mark, has } from 'loreli/marker';

/**
 * @param {Array} [agents]
 * @param {object} [cfgOverrides]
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
    activity() {},
    refresh: async function refresh() { return false; }
  };
}

/**
 * @param {object} [opts]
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

describe('ReviewWorkflow', { concurrency: 1 }, function reviewLocalPolSuite() {
  describe('#scan() local idle eviction via PoL', function localPolSuite() {

    it('does not evict local idle agent on first detection — posts PoL request instead', async function firstIdleDetection() {
      const orch = stubOrch([
        { identity: { name: 'ratchet-0', provider: 'openai' }, role: 'reviewer', state: 'working' }
      ]);
      orch._lastActivity.set('ratchet-0', new Date(Date.now() - 700000).toISOString());

      const hub = stubHub({
        prs: [],
        comments: { 42: [] }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'ratchet-0',
        rounds: 0,
        dispatchedAt: Date.now() - 100000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), true,
        'should NOT evict — PoL request posted, waiting for response');
      const polRequest = hub.posted.find(function isPoL(p) {
        return p.number === 42 && has(p.body, 'proof-of-life');
      });
      assert.ok(polRequest, 'must post a proof-of-life request for the idle local agent');
    });

    it('evicts local idle agent when alive response is unhealthy', async function unhealthyResponse() {
      const requestTs = Date.now() - 60000;
      const responseTs = Date.now() - 30000;
      const orch = stubOrch([
        { identity: { name: 'ratchet-0', provider: 'openai' }, role: 'reviewer', state: 'working' }
      ]);
      orch._lastActivity.set('ratchet-0', new Date(Date.now() - 700000).toISOString());
      orch.sessionId = 'sess-A';
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };

      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: mark('proof-of-life', { agent: 'ratchet-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() },
            { body: mark('alive', { agent: 'ratchet-0', ts: String(responseTs), status: 'unhealthy' }), created_at: new Date(responseTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'ratchet-0',
        rounds: 1,
        dispatchedAt: Date.now() - 100000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false,
        'should evict — alive response confirmed unhealthy');
      assert.equal(wf._evictedRounds.get(42)?.rounds, 1, 'should preserve round count');
    });

    it('keeps local idle agent when alive response is healthy', async function healthyResponse() {
      const requestTs = Date.now() - 60000;
      const responseTs = Date.now() - 30000;
      const orch = stubOrch([
        { identity: { name: 'ratchet-0', provider: 'openai' }, role: 'reviewer', state: 'working' }
      ]);
      orch._lastActivity.set('ratchet-0', new Date(Date.now() - 700000).toISOString());
      orch.sessionId = 'sess-A';

      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: mark('proof-of-life', { agent: 'ratchet-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() },
            { body: mark('alive', { agent: 'ratchet-0', ts: String(responseTs), status: 'healthy' }), created_at: new Date(responseTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'ratchet-0',
        rounds: 0,
        dispatchedAt: Date.now() - 100000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), true,
        'should NOT evict — PoL confirmed agent is healthy');
    });

    it('evicts local idle agent when own PoL request times out', async function ownRequestTimedOut() {
      const requestTs = Date.now() - 600000;
      const orch = stubOrch([
        { identity: { name: 'ratchet-0', provider: 'openai' }, role: 'reviewer', state: 'working' }
      ]);
      orch._lastActivity.set('ratchet-0', new Date(Date.now() - 1200000).toISOString());
      orch.sessionId = 'sess-A';
      orch.clientIdentity = { name: 'Loreli', provider: 'loreli' };

      const hub = stubHub({
        prs: [],
        comments: {
          42: [
            { body: mark('proof-of-life', { agent: 'ratchet-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() }
          ]
        }
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(42, {
        agent: 'act-0',
        reviewer: 'ratchet-0',
        rounds: 0,
        dispatchedAt: Date.now() - 1200000
      });

      await wf.scan('owner/repo');

      assert.equal(wf._watched.has(42), false,
        'should evict — PoL request timed out with no response');
    });
  });
});
