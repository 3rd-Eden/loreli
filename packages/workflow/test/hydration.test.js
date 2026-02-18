/**
 * Proof-of-life startup hydration tests.
 *
 * Verifies that the responder handler naturally handles pre-existing
 * proof-of-life requests from before a restart — no special
 * hydration logic needed because state lives on GitHub.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { responder } from '../src/proof-of-life.js';
import { mark } from 'loreli/marker';

/**
 * @param {Array} agents
 * @returns {object}
 */
function stubOrch(agents = []) {
  const agentMap = new Map();
  for (const a of agents) agentMap.set(a.identity.name, a);

  return {
    agents: agentMap,
    async health(name) {
      const agent = agentMap.get(name);
      if (!agent) return { alive: false, status: 'not-found', details: `${name} not registered` };
      return { alive: true, status: 'healthy', details: `${name} is active`, outputLength: 100 };
    }
  };
}

/**
 * @param {object} opts
 * @returns {object}
 */
function stubHub(opts = {}) {
  const posted = [];
  const commentsByNumber = opts.comments ?? {};
  return {
    posted,
    issues: async function issues() { return opts.issues ?? []; },
    pulls: async function pulls() { return opts.prs ?? []; },
    comments: async function comments(_repo, number) {
      return commentsByNumber[number] ?? [];
    },
    as: function as() {
      return {
        comment: async function comment(repo, number, body) {
          posted.push({ repo, number, body });
        }
      };
    }
  };
}

describe('Proof-of-life hydration', { concurrency: 1 }, function hydrationSuite() {

  it('responds to pre-existing requests from before restart', async function preExisting() {
    const oldTs = String(Date.now() - 120000);
    const requestBody = mark('proof-of-life', { agent: 'megatron-0', ts: oldTs });

    const orch = stubOrch([
      { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }
    ]);

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [],
      comments: { 5: [{ body: requestBody, created_at: new Date(Number(oldTs)).toISOString() }] }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 1,
      'should respond to pre-existing request on first tick after restart');
    assert.equal(hub.posted[0].number, 5);
  });

  it('skips pre-existing requests that already have a response', async function alreadyAnswered() {
    const requestTs = String(Date.now() - 240000);
    const responseTs = String(Date.now() - 120000);

    const orch = stubOrch([
      { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }
    ]);

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [],
      comments: {
        5: [
          { body: mark('proof-of-life', { agent: 'megatron-0', ts: requestTs }), created_at: new Date(Number(requestTs)).toISOString() },
          { body: mark('alive', { agent: 'megatron-0', ts: responseTs, status: 'healthy' }), created_at: new Date(Number(responseTs)).toISOString() }
        ]
      }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 0,
      'should not double-respond to a request that already has a response');
  });
});
