/**
 * Orchestrator.refresh() — tmux-based activity detection tests.
 *
 * Verifies that refresh() detects real pane output changes, updates
 * _lastActivity accordingly, and returns false when the agent is
 * truly idle or capture fails.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Orchestrator } from '../src/index.js';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Config } from 'loreli/config';

/**
 * Create a fake agent with controllable capture output.
 *
 * @param {object} opts
 * @returns {object}
 */
function fakeAgent(opts = {}) {
  let output = opts.output ?? 'initial output';
  return {
    identity: { name: opts.name ?? 'test-0', provider: 'anthropic' },
    role: opts.role ?? 'action',
    get state() { return opts.state ?? 'working'; },
    async alive() { return opts.alive ?? true; },
    async capture() {
      if (opts.captureError) throw new Error('pane dead');
      return output;
    },
    setOutput(val) { output = val; }
  };
}

function setup() {
  const config = new Config();
  const registry = new Registry();
  const backends = new BackendRegistry();
  return new Orchestrator({
    hub: {},
    identityRegistry: registry,
    backendRegistry: backends,
    storage: { home: '/tmp' },
    config
  });
}

describe('Orchestrator', { concurrency: 1 }, function orchestratorRefreshSuite() {
  describe('#refresh()', function refreshSuite() {

    it('returns false on first call (no previous hash to compare)', async function firstCall() {
      const orch = setup();
      const agent = fakeAgent({ output: 'hello world' });
      orch.agents.set('test-0', agent);

      const result = await orch.refresh('test-0');

      assert.equal(result, false, 'first call seeds the hash, no prior to compare');
      assert.ok(orch._lastPaneHash.has('test-0'), 'should store the hash');
    });

    it('returns true and updates _lastActivity when pane output changes', async function outputChanged() {
      const orch = setup();
      const agent = fakeAgent({ output: 'output v1' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date(Date.now() - 700000).toISOString());

      await orch.refresh('test-0');
      agent.setOutput('output v2');

      const result = await orch.refresh('test-0');

      assert.equal(result, true, 'should detect pane output change');
      const ts = new Date(orch._lastActivity.get('test-0')).getTime();
      assert.ok(Date.now() - ts < 5000, '_lastActivity should be refreshed to now');
    });

    it('returns false when pane output is identical', async function outputSame() {
      const orch = setup();
      const agent = fakeAgent({ output: 'same output' });
      orch.agents.set('test-0', agent);

      await orch.refresh('test-0');
      const result = await orch.refresh('test-0');

      assert.equal(result, false, 'should report no change');
    });

    it('returns false when capture fails', async function captureFails() {
      const orch = setup();
      const agent = fakeAgent({ captureError: true });
      orch.agents.set('test-0', agent);

      const result = await orch.refresh('test-0');

      assert.equal(result, false, 'should return false on capture failure');
    });

    it('returns false for unknown agent', async function unknownAgent() {
      const orch = setup();

      const result = await orch.refresh('ghost-0');

      assert.equal(result, false);
    });

    it('returns false for agent without capture method', async function noCapture() {
      const orch = setup();
      orch.agents.set('test-0', { identity: { name: 'test-0' } });

      const result = await orch.refresh('test-0');

      assert.equal(result, false);
    });

    it('returns false when pane output changed but contains a fatal error', async function fatalInActivePane() {
      const orch = setup();
      const agent = fakeAgent({ output: 'Starting up...' });
      orch.agents.set('test-0', agent);

      await orch.refresh('test-0');
      agent.setOutput('Unable to connect to API (ConnectionRefused)\nRetrying in 10 seconds… (attempt 1/10)');

      const result = await orch.refresh('test-0');

      assert.equal(result, false,
        'should NOT treat fatal-error pane changes as real activity');
    });
  });

  describe('#health() with refresh()', function healthRefreshSuite() {

    it('reports healthy when _lastActivity is stale but pane output changed', async function staleButActive() {
      const orch = setup();
      const agent = fakeAgent({ output: 'output v1', alive: true, state: 'working' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date(Date.now() - 700000).toISOString());

      // Seed the hash first
      await orch.refresh('test-0');
      // Change the output
      agent.setOutput('output v2');

      const result = await orch.health('test-0');

      assert.equal(result.alive, true);
      assert.equal(result.status, 'healthy', 'should be healthy — tmux activity detected');
    });

    it('reports unhealthy when _lastActivity is stale and pane output unchanged', async function staleAndIdle() {
      const orch = setup();
      const agent = fakeAgent({ output: 'same output', alive: true, state: 'working' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date(Date.now() - 700000).toISOString());

      // Seed the hash, call health — output hasn't changed
      await orch.refresh('test-0');

      const result = await orch.health('test-0');

      assert.equal(result.alive, true);
      assert.equal(result.status, 'unhealthy', 'should be unhealthy — no tmux activity either');
    });
  });
});
