/**
 * Proof-of-life reactor responder tests.
 *
 * Verifies the handler that scans open issues/PRs for proof-of-life
 * requests targeting local agents, runs health checks, and posts
 * themed alive responses.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { responder } from '../src/proof-of-life.js';
import { mark } from 'loreli/marker';

/**
 * Create a stub orchestrator with controllable agents and health results.
 *
 * @param {Array} agents - Agent objects with { identity, role, state }.
 * @param {object} [healthOverrides] - Map of agent name to health verdict.
 * @returns {object}
 */
function stubOrch(agents = [], healthOverrides = {}) {
  const agentMap = new Map();
  for (const a of agents) agentMap.set(a.identity.name, a);

  return {
    agents: agentMap,
    async health(name) {
      if (healthOverrides[name]) return healthOverrides[name];
      const agent = agentMap.get(name);
      if (!agent) return { alive: false, status: 'not-found', details: `agent ${name} not registered` };
      return { alive: true, status: 'healthy', details: `agent ${name} is active`, outputLength: 100 };
    }
  };
}

/**
 * Create a stub hub that records posted comments and returns preset data.
 *
 * @param {object} opts - Issue, PR, and comment presets.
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

describe('proofOfLife responder', { concurrency: 1 }, function responderSuite() {

  it('responds to a proof-of-life request targeting a local agent', async function respondsToRequest() {
    const ts = String(Date.now() - 60000);
    const requestBody = mark('proof-of-life', { agent: 'megatron-0', ts });

    const orch = stubOrch([
      { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }
    ]);

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [],
      comments: { 5: [{ body: requestBody, created_at: new Date().toISOString() }] }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 1, 'should post one alive response');
    assert.equal(hub.posted[0].number, 5);
    assert.ok(hub.posted[0].body.includes('healthy'), 'response should mention health status');
  });

  it('ignores requests for agents not in the local map', async function ignoresForeign() {
    const requestBody = mark('proof-of-life', { agent: 'optimus-0', ts: String(Date.now()) });

    const orch = stubOrch([
      { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }
    ]);

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [],
      comments: { 5: [{ body: requestBody, created_at: new Date().toISOString() }] }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 0, 'should not respond to requests for foreign agents');
  });

  it('does not double-respond when alive response already exists', async function noDoubleResponse() {
    const requestTs = String(Date.now() - 120000);
    const responseTs = String(Date.now() - 60000);

    const requestBody = mark('proof-of-life', { agent: 'megatron-0', ts: requestTs });
    const responseBody = mark('alive', { agent: 'megatron-0', ts: responseTs, status: 'healthy' });

    const orch = stubOrch([
      { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }
    ]);

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [],
      comments: {
        5: [
          { body: requestBody, created_at: new Date(Number(requestTs)).toISOString() },
          { body: responseBody, created_at: new Date(Number(responseTs)).toISOString() }
        ]
      }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 0, 'should not respond again');
  });

  it('scans both issues and PRs', async function scansBothTypes() {
    const issueRequest = mark('proof-of-life', { agent: 'megatron-0', ts: String(Date.now()) });
    const prRequest = mark('proof-of-life', { agent: 'ratchet-0', ts: String(Date.now()) });

    const orch = stubOrch([
      { identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' },
      { identity: { name: 'ratchet-0', provider: 'anthropic' }, role: 'reviewer', state: 'working' }
    ]);

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [{ number: 10 }],
      comments: {
        5: [{ body: issueRequest, created_at: new Date().toISOString() }],
        10: [{ body: prRequest, created_at: new Date().toISOString() }]
      }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 2, 'should respond on both issue and PR');
    const numbers = hub.posted.map(function n(p) { return p.number; });
    assert.ok(numbers.includes(5));
    assert.ok(numbers.includes(10));
  });

  it('reports unhealthy when agent pane is dead', async function unhealthyResponse() {
    const requestBody = mark('proof-of-life', { agent: 'megatron-0', ts: String(Date.now()) });

    const orch = stubOrch(
      [{ identity: { name: 'megatron-0', provider: 'openai' }, role: 'action', state: 'working' }],
      { 'megatron-0': { alive: false, status: 'unhealthy', details: 'agent megatron-0 pane is dead' } }
    );

    const hub = stubHub({
      issues: [{ number: 5 }],
      prs: [],
      comments: { 5: [{ body: requestBody, created_at: new Date().toISOString() }] }
    });

    const handler = responder(orch, hub);
    await handler('owner/repo');

    assert.equal(hub.posted.length, 1);
    assert.ok(hub.posted[0].body.includes('unhealthy'));
  });
});
