/**
 * Health check tests — multi-signal agent health assessment.
 *
 * Tests the orchestrator's health(name) method that evaluates an
 * agent across: tmux liveness, output delta, state machine, and
 * activity recency.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Orchestrator } from '../src/index.js';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Config } from 'loreli/config';

/**
 * Create a fake agent with controllable health signals.
 *
 * @param {object} opts - Signal overrides.
 * @param {boolean} [opts.alive] - Whether tmux pane is alive.
 * @param {string} [opts.output] - Captured terminal output.
 * @param {string} [opts.state] - Agent state machine value.
 * @returns {object} Fake agent.
 */
function fakeAgent(opts = {}) {
  let state = opts.state ?? 'working';
  return {
    identity: { name: opts.name ?? 'test-0', provider: 'anthropic' },
    role: opts.role ?? 'action',
    get state() { return state; },
    async alive() { return opts.alive ?? true; },
    async capture() { return opts.output ?? 'some output'; }
  };
}

/**
 * Create an orchestrator for health testing.
 *
 * @returns {Orchestrator}
 */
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

describe('Orchestrator', { concurrency: 1 }, function orchestratorHealthSuite() {
  describe('#health()', function healthSuite() {

    it('returns healthy when all signals are positive', async function allHealthy() {
      const orch = setup();
      const agent = fakeAgent({ alive: true, output: 'working on task...', state: 'working' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date().toISOString());

      const result = await orch.health('test-0');

      assert.equal(result.alive, true);
      assert.equal(result.status, 'healthy');
    });

    it('returns unhealthy when tmux pane is dead', async function deadPane() {
      const orch = setup();
      const agent = fakeAgent({ alive: false, state: 'working' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date().toISOString());

      const result = await orch.health('test-0');

      assert.equal(result.alive, false);
      assert.equal(result.status, 'unhealthy');
      assert.ok(result.details.includes('dead'), 'details should mention dead pane');
    });

    it('returns unhealthy when agent is dormant', async function dormantAgent() {
      const orch = setup();
      const agent = fakeAgent({ alive: true, state: 'dormant' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date().toISOString());

      const result = await orch.health('test-0');

      assert.equal(result.alive, false);
      assert.equal(result.status, 'unhealthy');
    });

    it('returns unhealthy when activity is stale', async function staleActivity() {
      const orch = setup();
      const agent = fakeAgent({ alive: true, state: 'working' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date(Date.now() - 700000).toISOString());

      const result = await orch.health('test-0');

      assert.equal(result.alive, true);
      assert.equal(result.status, 'unhealthy');
      assert.ok(result.details.includes('stale'), 'details should mention stale activity');
    });

    it('returns not-found when agent does not exist', async function unknownAgent() {
      const orch = setup();

      const result = await orch.health('ghost-0');

      assert.equal(result.alive, false);
      assert.equal(result.status, 'not-found');
    });

    it('includes output length in details for healthy agents', async function outputLength() {
      const orch = setup();
      const agent = fakeAgent({ alive: true, output: 'x'.repeat(500), state: 'working' });
      orch.agents.set('test-0', agent);
      orch._lastActivity.set('test-0', new Date().toISOString());

      const result = await orch.health('test-0');

      assert.equal(result.alive, true);
      assert.equal(typeof result.outputLength, 'number');
      assert.equal(result.outputLength, 500);
    });
  });
});
