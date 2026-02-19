/**
 * Workflow.check() — unified proof-of-life gate tests.
 *
 * Verifies the status-aware PoL gate that all eviction decisions
 * route through, regardless of whether the agent is local or foreign.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Workflow } from '../src/index.js';
import { mark } from 'loreli/marker';

class TestWorkflow extends Workflow {
  static role = 'action';
  static template = '/dev/null';
}

/**
 * @param {object} [overrides]
 * @returns {object}
 */
function stubOrch(overrides = {}) {
  return {
    agents: new Map(),
    identityRegistry: { pair() { return null; } },
    sessionId: overrides.sessionId ?? 'sess-A',
    cfg: { get(key) { return key === 'proofOfLife.timeout' ? (overrides.timeout ?? 300000) : undefined; } }
  };
}

/**
 * @param {Array} [preset] - Comments to return from comments().
 * @returns {object}
 */
function stubHub(preset = []) {
  const posted = [];
  return {
    posted,
    comments: async function comments() { return preset; },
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

describe('Workflow', { concurrency: 1 }, function workflowCheckSuite() {
  describe('#check()', function checkSuite() {

    it('returns requested and posts PoL request on first call', async function firstCall() {
      const hub = stubHub([]);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'requested');
      assert.equal(hub.posted.length, 1, 'should post a proof-of-life request');
    });

    it('returns active when alive response has status healthy', async function healthyAlive() {
      const requestTs = Date.now() - 60000;
      const responseTs = Date.now() - 30000;
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() },
        { body: mark('alive', { agent: 'megatron-0', ts: String(responseTs), status: 'healthy' }), created_at: new Date(responseTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'active');
    });

    it('returns release when alive response has status unhealthy', async function unhealthyAlive() {
      const requestTs = Date.now() - 60000;
      const responseTs = Date.now() - 30000;
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() },
        { body: mark('alive', { agent: 'megatron-0', ts: String(responseTs), status: 'unhealthy' }), created_at: new Date(responseTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'release');
    });

    it('returns pending when PoL request exists but no response yet', async function pendingNoResponse() {
      const requestTs = Date.now() - 60000;
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'pending');
    });

    it('returns release when own PoL request timed out with no response', async function ownRequestExpired() {
      const requestTs = Date.now() - 600000;
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts: String(requestTs), orch: 'sess-A' }), created_at: new Date(requestTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'release');
    });

    it('returns active when recent GitHub activity exists and no PoL request', async function recentActivity() {
      const comments = [
        { body: 'working on review', created_at: new Date().toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'active');
    });

    it('posts fresh request when expired PoL is from different orchestrator', async function foreignOrchExpired() {
      const requestTs = Date.now() - 600000;
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts: String(requestTs), orch: 'sess-B' }), created_at: new Date(requestTs).toISOString() },
        { body: 'old work', created_at: new Date(Date.now() - 900000).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'requested');
      assert.equal(hub.posted.length, 1, 'should post our own PoL request');
    });

    it('returns release when foreign orch alive response is unhealthy', async function foreignUnhealthy() {
      const requestTs = Date.now() - 60000;
      const responseTs = Date.now() - 30000;
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts: String(requestTs), orch: 'sess-B' }), created_at: new Date(requestTs).toISOString() },
        { body: mark('alive', { agent: 'megatron-0', ts: String(responseTs), status: 'unhealthy' }), created_at: new Date(responseTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const verdict = await wf.check('owner/repo', 5, 'megatron-0');

      assert.equal(verdict, 'release', 'should release when any alive response says unhealthy');
    });
  });
});
