/**
 * Proof-of-life comment protocol tests.
 *
 * Tests the request/response marker system that enables distributed
 * orchestrators to verify foreign claim liveness via GitHub comments.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Workflow } from '../src/index.js';
import { mark, has, parse } from 'loreli/marker';

/**
 * Concrete workflow subclass for testing.
 */
class TestWorkflow extends Workflow {
  static role = 'action';
  static template = '/dev/null';
}

/**
 * Minimal orchestrator stub.
 *
 * @returns {object}
 */
function stubOrch() {
  return {
    agents: new Map(),
    identityRegistry: { pair() { return null; } }
  };
}

/**
 * Stub hub that records posted comments and returns preset comments.
 *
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

describe('Workflow', { concurrency: 1 }, function workflowProofOfLifeSuite() {
  describe('#requestProofOfLife()', function requestSuite() {

    it('posts a themed scoped comment when clientIdentity is present', async function themedRequest() {
      const identity = {
        name: 'orchestrator-0',
        proofOfLife(agent) { return `Council checks on **${agent}**`; }
      };
      const orch = stubOrch();
      orch.clientIdentity = identity;
      const hub = stubHub();
      const wf = new TestWorkflow(orch, hub);

      await wf.requestProofOfLife('owner/repo', 5, 'megatron-0');

      assert.equal(hub.posted.length, 1);
      const { body, number, scoped } = hub.posted[0];
      assert.equal(number, 5);
      assert.equal(scoped, true, 'comment must be posted via scoped hub');
      assert.ok(body.includes('Council checks on **megatron-0**'), 'body must contain themed visible text');
      assert.ok(has(body, 'proof-of-life'), 'body must contain proof-of-life marker');
      const data = parse(body, 'proof-of-life');
      assert.equal(data.agent, 'megatron-0');
      assert.ok(data.ts, 'marker must include timestamp');
    });

    it('falls back to unscoped invisible marker without clientIdentity', async function fallbackRequest() {
      const hub = stubHub();
      const wf = new TestWorkflow(stubOrch(), hub);

      await wf.requestProofOfLife('owner/repo', 5, 'megatron-0');

      assert.equal(hub.posted.length, 1);
      const { body, scoped } = hub.posted[0];
      assert.equal(scoped, undefined, 'should not be scoped');
      assert.ok(has(body, 'proof-of-life'), 'body must contain proof-of-life marker');
    });

    it('embeds orchestrator sessionId in marker when available', async function orchField() {
      const identity = {
        name: 'Loreli',
        proofOfLife(agent) { return `Checking on **${agent}**`; }
      };
      const orch = stubOrch();
      orch.clientIdentity = identity;
      orch.sessionId = 'sess-abc-123';
      const hub = stubHub();
      const wf = new TestWorkflow(orch, hub);

      await wf.requestProofOfLife('owner/repo', 5, 'megatron-0');

      const data = parse(hub.posted[0].body, 'proof-of-life');
      assert.equal(data.orch, 'sess-abc-123', 'marker must include orchestrator sessionId');
    });

    it('omits orch field when sessionId is absent', async function noOrch() {
      const hub = stubHub();
      const wf = new TestWorkflow(stubOrch(), hub);

      await wf.requestProofOfLife('owner/repo', 5, 'megatron-0');

      const data = parse(hub.posted[0].body, 'proof-of-life');
      assert.equal(data.orch, undefined, 'marker should not include orch when sessionId missing');
    });
  });

  describe('#respondProofOfLife()', function respondSuite() {

    it('posts a themed alive response with embedded marker', async function postsResponse() {
      const hub = stubHub();
      const wf = new TestWorkflow(stubOrch(), hub);
      const identity = { name: 'optimus-0', provider: 'anthropic' };

      await wf.respondProofOfLife('owner/repo', 5, identity, 'action', {
        alive: true, status: 'healthy', details: 'agent optimus-0 is active', outputLength: 200
      });

      assert.equal(hub.posted.length, 1);
      const { body } = hub.posted[0];
      assert.ok(has(body, 'alive'), 'body must contain alive marker');
      const data = parse(body, 'alive');
      assert.equal(data.agent, 'optimus-0');
      assert.equal(data.status, 'healthy');
    });
  });

  describe('#findProofOfLifeRequest()', function findRequestSuite() {

    it('finds a pending request for a specific agent', async function findsRequest() {
      const ts = String(Date.now());
      const comments = [
        { body: 'some unrelated comment', created_at: new Date().toISOString() },
        { body: mark('proof-of-life', { agent: 'megatron-0', ts }), created_at: new Date().toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findProofOfLifeRequest('owner/repo', 5, 'megatron-0');

      assert.ok(found, 'should find the request');
      assert.equal(found.agent, 'megatron-0');
      assert.equal(found.ts, ts);
    });

    it('returns null when no request exists', async function noRequest() {
      const hub = stubHub([{ body: 'just a regular comment', created_at: new Date().toISOString() }]);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findProofOfLifeRequest('owner/repo', 5, 'megatron-0');

      assert.equal(found, null);
    });

    it('returns null when request targets a different agent', async function wrongAgent() {
      const comments = [
        { body: mark('proof-of-life', { agent: 'optimus-0', ts: String(Date.now()) }), created_at: new Date().toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findProofOfLifeRequest('owner/repo', 5, 'megatron-0');

      assert.equal(found, null);
    });

    it('filters by orchestrator sessionId when orch is provided', async function orchFilter() {
      const ts = String(Date.now());
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts, orch: 'sess-A' }), created_at: new Date().toISOString() },
        { body: mark('proof-of-life', { agent: 'megatron-0', ts, orch: 'sess-B' }), created_at: new Date().toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findProofOfLifeRequest('owner/repo', 5, 'megatron-0', 'sess-B');

      assert.ok(found, 'should find request matching orch filter');
      assert.equal(found.orch, 'sess-B');
    });

    it('returns null when orch filter does not match any request', async function orchMismatch() {
      const ts = String(Date.now());
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts, orch: 'sess-A' }), created_at: new Date().toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findProofOfLifeRequest('owner/repo', 5, 'megatron-0', 'sess-B');

      assert.equal(found, null, 'should not match request from a different orchestrator');
    });

    it('returns any matching request when orch is omitted', async function noOrchFilter() {
      const ts = String(Date.now());
      const comments = [
        { body: mark('proof-of-life', { agent: 'megatron-0', ts, orch: 'sess-A' }), created_at: new Date().toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findProofOfLifeRequest('owner/repo', 5, 'megatron-0');

      assert.ok(found, 'should find any request when orch is not provided');
      assert.equal(found.orch, 'sess-A');
    });
  });

  describe('#findAliveResponse()', function findResponseSuite() {

    it('finds an alive response posted after a given timestamp', async function findsResponse() {
      const requestTs = Date.now() - 60000;
      const responseTs = Date.now() - 30000;
      const comments = [
        { body: mark('alive', { agent: 'megatron-0', ts: String(responseTs), status: 'healthy' }), created_at: new Date(responseTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findAliveResponse('owner/repo', 5, 'megatron-0', requestTs);

      assert.ok(found, 'should find the alive response');
      assert.equal(found.status, 'healthy');
    });

    it('returns null when response precedes the request timestamp', async function staleResponse() {
      const requestTs = Date.now();
      const oldTs = Date.now() - 120000;
      const comments = [
        { body: mark('alive', { agent: 'megatron-0', ts: String(oldTs), status: 'healthy' }), created_at: new Date(oldTs).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const found = await wf.findAliveResponse('owner/repo', 5, 'megatron-0', requestTs);

      assert.equal(found, null, 'should not match a response from before the request');
    });
  });

  describe('#hasRecentActivity()', function activitySuite() {

    it('returns true when a comment exists within the timeout window', async function recentActivity() {
      const comments = [
        { body: 'agent is working', created_at: new Date(Date.now() - 60000).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const recent = await wf.hasRecentActivity('owner/repo', 5, 300000);

      assert.equal(recent, true);
    });

    it('returns false when all comments are older than the timeout', async function staleActivity() {
      const comments = [
        { body: 'old work', created_at: new Date(Date.now() - 600000).toISOString() }
      ];
      const hub = stubHub(comments);
      const wf = new TestWorkflow(stubOrch(), hub);

      const recent = await wf.hasRecentActivity('owner/repo', 5, 300000);

      assert.equal(recent, false);
    });
  });
});
