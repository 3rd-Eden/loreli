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
import { mark } from 'loreli/marker';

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
  });
});
