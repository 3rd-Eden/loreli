/**
 * Rapid-death detection tests.
 *
 * When an agent dies within seconds of spawning, the orchestrator
 * records a backend failure and transitions the agent to dormant.
 * This enables scale() to fall back to cursor-agent on the next tick.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Orchestrator } from '../src/index.js';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Config } from 'loreli/config';

/**
 * Create a fake agent that reports dead on alive().
 *
 * @param {string} name - Agent identity name.
 * @param {string} backend - Backend name for degradation tracking.
 * @returns {object} Fake agent.
 */
function deadAgent(name, backend) {
  let state = 'idle';
  return {
    identity: { name, provider: 'openai' },
    role: 'reviewer',
    backend,
    cwd: '/tmp',
    _state: 'idle',
    get state() { return state; },
    async alive() { return false; },
    async spawn() { state = 'spawned'; },
    async stop() { state = 'dormant'; },
    canTransition(target) {
      const transitions = {
        idle: ['spawned', 'dormant'],
        spawned: ['working', 'dormant'],
        working: ['dormant'],
        dormant: ['spawned']
      };
      return transitions[state]?.includes(target) ?? false;
    },
    transition(target) { state = target; }
  };
}

/**
 * Create a fake agent that stays alive.
 *
 * @param {string} name - Agent identity name.
 * @param {string} backend - Backend name.
 * @returns {object} Fake agent.
 */
function liveAgent(name, backend) {
  let state = 'idle';
  return {
    identity: { name, provider: 'openai' },
    role: 'reviewer',
    backend,
    cwd: '/tmp',
    get state() { return state; },
    async alive() { return true; },
    async spawn() { state = 'spawned'; },
    async stop() { state = 'dormant'; },
    canTransition() { return true; },
    transition(target) { state = target; }
  };
}

/**
 * Create a fake agent that is alive but has a fatal error in its pane.
 * Simulates Claude Code sitting at a prompt after a budget_exceeded error.
 *
 * @param {string} name - Agent identity name.
 * @param {string} backend - Backend name.
 * @param {string} paneContent - Content that capture() returns.
 * @returns {object} Fake agent.
 */
function stuckAgent(name, backend, paneContent) {
  let state = 'idle';
  return {
    identity: { name, provider: 'anthropic' },
    role: 'planner',
    backend,
    cwd: '/tmp',
    get state() { return state; },
    async alive() { return true; },
    async capture() { return paneContent; },
    async spawn() { state = 'spawned'; },
    async stop() { state = 'dormant'; },
    canTransition(target) {
      const transitions = {
        idle: ['spawned', 'dormant'],
        spawned: ['working', 'dormant'],
        working: ['dormant'],
        dormant: ['spawned']
      };
      return transitions[state]?.includes(target) ?? false;
    },
    transition(target) { state = target; }
  };
}

describe('Orchestrator', function rapidDeathSuite() {
  describe('rapid-death detection', function detectionSuite() {
    it('records backend failure when agent dies within delay window', async function recordsFailure() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const agent = deadAgent('jazz-0', 'codex');
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends._failures.get('codex')?.count, 1,
        'should record one failure after first rapid death');
      assert.equal(agent.state, 'dormant',
        'dead agent should be transitioned to dormant');
    });

    it('marks backend degraded after two consecutive rapid deaths', async function degradedAfterTwo() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      // First rapid death
      const agent1 = deadAgent('jazz-0', 'codex');
      await orch.spawn(agent1);
      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends.degraded('codex'), false,
        'one failure is not enough for degradation');

      // Second rapid death — same backend, different agent
      const agent2 = deadAgent('jazz-1', 'codex');
      await orch.spawn(agent2);
      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends.degraded('codex'), true,
        'codex should be degraded after two consecutive rapid deaths');
    });

    it('does not record failure when agent stays alive', async function noFalsePositive() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const agent = liveAgent('jazz-0', 'codex');
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends.degraded('codex'), false,
        'codex should NOT be marked degraded when agent is alive');
    });

    it('emits rapid-death event with backend name', async function emitsEvent() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const events = [];
      orch.on('rapid-death', function capture(evt) { events.push(evt); });

      const agent = deadAgent('jazz-0', 'codex');
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(events.length, 1);
      assert.equal(events[0].name, 'jazz-0');
      assert.equal(events[0].backend, 'codex');
    });

    it('detects stuck-alive agent with budget_exceeded error in pane', async function stuckAlive() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 200 } });

      const backends = new BackendRegistry();
      backends.backends.set('claude', { cls: null, provider: 'anthropic' });
      backends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const pane = [
        '❯ Read the complete task instructions...',
        '  ⎿  API Error: 400 {"error":{"message":"Budget has been exceeded! Current cost: 300.02, Max budget: 300.0","type":"budget_exceeded","param":null,"code":"400"}}',
        '❯ '
      ].join('\n');

      const agent = stuckAgent('megatron-0', 'claude', pane);
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 500); });

      assert.equal(backends._failures.get('claude')?.count, 1,
        'should record failure for stuck-alive agent with budget error');
      assert.equal(agent.state, 'dormant',
        'stuck-alive agent should be transitioned to dormant');
    });

    it('detects stuck-alive agent with rate limit error', async function stuckRateLimit() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 200 } });

      const backends = new BackendRegistry();
      backends.backends.set('claude', { cls: null, provider: 'anthropic' });
      backends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const agent = stuckAgent('megatron-0', 'claude', 'ERROR: rate limit exceeded for model');
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 500); });

      assert.equal(backends._failures.get('claude')?.count, 1,
        'should record failure for rate-limited agent');
    });

    it('detects stuck-alive codex usage-limit prompt as fatal', async function stuckUsageLimitPrompt() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 200 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const pane = [
        "You've hit your usage limit. Upgrade to Pro",
        'Approaching rate limits',
        '1. Switch to gpt-5.1-codex-mini'
      ].join('\n');
      const agent = stuckAgent('jazz-0', 'codex', pane);
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 500); });

      assert.equal(backends._failures.get('codex')?.count, 1,
        'should record failure for codex usage-limit prompts');
      assert.equal(agent.state, 'dormant',
        'usage-limited agent should be transitioned to dormant');
    });

    it('does not trigger stuck-alive for normal working agent', async function noFalseStuck() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();
      backends.backends.set('claude', { cls: null, provider: 'anthropic' });
      backends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const agent = stuckAgent('megatron-0', 'claude', '❯ Working on the task...\nReading files...\nCreating plan...');
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends._failures.size, 0,
        'should NOT record failure for a working agent');
    });

    it('does not trigger stuck-alive for agent without capture()', async function noCaptureMethod() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      // Live agent without capture — should not throw
      const agent = liveAgent('jazz-0', 'codex');
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends._failures.size, 0,
        'should not fail when agent has no capture method');
    });

    it('falls back to backend diagnose() and remediates option_dialog with Enter', async function fallbackRemediation() {
      const { CodexBackend } = await import('../../agent/src/backends/codex.js');
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 200 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: CodexBackend, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const keysSent = [];
      const events = [];
      orch.on('rapid-death', function capture(evt) { events.push(evt); });

      const pane = '  ✨ Update available! 0.104.0 -> 0.105.0\n\n  Press enter to continue';
      let state = 'idle';
      const agent = {
        identity: { name: 'jazz-0', provider: 'openai' },
        role: 'risk',
        backend: 'codex',
        cwd: '/tmp',
        paneId: '%99',
        get state() { return state; },
        async alive() { return true; },
        async capture() { return pane; },
        async spawn() { state = 'spawned'; },
        async stop() { state = 'dormant'; },
        canTransition(target) {
          const transitions = {
            idle: ['spawned', 'dormant'],
            spawned: ['working', 'dormant'],
            working: ['dormant'],
            dormant: ['spawned']
          };
          return transitions[state]?.includes(target) ?? false;
        },
        transition(target) { state = target; }
      };

      const { Tmux } = await import('loreli/tmux');
      const origKeys = Tmux.prototype.keys;
      Tmux.prototype.keys = async function patchedKeys(paneId, key) { keysSent.push({ paneId, key }); };

      try {
        await orch.spawn(agent);

        // classify timeout (200ms) + rapid-death delay (50ms) + slack
        await new Promise(function wait(r) { setTimeout(r, 500); });

        assert.ok(keysSent.length > 0,
          'should fall back to backend diagnose() and send Enter');
        assert.equal(keysSent[0].key, 'Enter');
        assert.equal(backends._failures.size, 0,
          'should NOT record hard failure for remediated dialog');
        assert.ok(backends._warnings.get('codex')?.count >= 1,
          'should record a soft warning');
        assert.equal(events.length, 1, 'should emit rapid-death event');
        assert.equal(events[0].reason, 'remediated');
        assert.equal(events[0].name, 'jazz-0');
        assert.equal(events[0].backend, 'codex');
      } finally {
        Tmux.prototype.keys = origKeys;
      }
    });

    it('prefers backend option_dialog diagnosis over LLM idle classification', async function fallbackOverridesIdle() {
      const { CodexBackend } = await import('../../agent/src/backends/codex.js');
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 200 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: CodexBackend, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      // Force classify() to return a non-actionable result that would
      // previously block backend diagnose remediation.
      backends.oneshot = async function classifyIdle() {
        return JSON.stringify({ category: 'idle', reasoning: 'looks idle' });
      };

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const keysSent = [];
      const events = [];
      orch.on('rapid-death', function capture(evt) { events.push(evt); });

      const pane = '  ✨ Update available! 0.104.0 -> 0.105.0\n\n  Press enter to continue';
      let state = 'idle';
      const agent = {
        identity: { name: 'jazz-2', provider: 'openai' },
        role: 'risk',
        backend: 'codex',
        cwd: '/tmp',
        paneId: '%97',
        get state() { return state; },
        async alive() { return true; },
        async capture() { return pane; },
        async spawn() { state = 'spawned'; },
        async stop() { state = 'dormant'; },
        canTransition(target) {
          const transitions = {
            idle: ['spawned', 'dormant'],
            spawned: ['working', 'dormant'],
            working: ['dormant'],
            dormant: ['spawned']
          };
          return transitions[state]?.includes(target) ?? false;
        },
        transition(target) { state = target; }
      };

      const { Tmux } = await import('loreli/tmux');
      const origKeys = Tmux.prototype.keys;
      Tmux.prototype.keys = async function patchedKeys(_paneId, key) { keysSent.push(key); };

      try {
        await orch.spawn(agent);
        await new Promise(function wait(r) { setTimeout(r, 500); });

        assert.ok(keysSent.length > 0,
          'should remediate using backend option_dialog diagnosis even when LLM says idle');
        assert.equal(keysSent[0], 'Enter');
        assert.equal(events.length, 1, 'should emit rapid-death remediated event');
        assert.equal(events[0].reason, 'remediated');
      } finally {
        Tmux.prototype.keys = origKeys;
      }
    });

    it('splits classify remedy strings into tmux key sequences', async function classifyRemedyString() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 200 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      backends.oneshot = async function classifyDialog() {
        return JSON.stringify({
          category: 'option_dialog',
          reasoning: 'model picker shown',
          confidence: 0.9,
          remedy: 'Down Enter'
        });
      };

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const keysSent = [];
      let state = 'idle';
      const agent = {
        identity: { name: 'jazz-3', provider: 'openai' },
        role: 'risk',
        backend: 'codex',
        cwd: '/tmp',
        paneId: '%96',
        get state() { return state; },
        async alive() { return true; },
        async capture() { return 'Choose model:\n1. Keep current\n2. Try new model'; },
        async spawn() { state = 'spawned'; },
        async stop() { state = 'dormant'; },
        canTransition(target) {
          const transitions = {
            idle: ['spawned', 'dormant'],
            spawned: ['working', 'dormant'],
            working: ['dormant'],
            dormant: ['spawned']
          };
          return transitions[state]?.includes(target) ?? false;
        },
        transition(target) { state = target; }
      };

      const { Tmux } = await import('loreli/tmux');
      const origKeys = Tmux.prototype.keys;
      Tmux.prototype.keys = async function patchedKeys(_paneId, ...keys) {
        for (const key of keys) keysSent.push(key);
      };

      try {
        await orch.spawn(agent);
        await new Promise(function wait(r) { setTimeout(r, 500); });

        assert.deepEqual(keysSent, ['Down', 'Enter'],
          'should split classify remedy string into discrete tmux keys');
      } finally {
        Tmux.prototype.keys = origKeys;
      }
    });

    it('sends diagnosis remedy keys instead of bare Enter for option_dialog', async function remedyKeys() {
      const { CodexBackend } = await import('../../agent/src/backends/codex.js');
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 1 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: CodexBackend, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      // Prevent classify from running real LLM calls — force the
      // fallback to backend.diagnose() which is what we're testing.
      const origOneshot = backends.oneshot.bind(backends);
      backends.oneshot = async function skipOneshot() {
        throw new Error('test: skip classify');
      };

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const keysSent = [];
      const pane = [
        '  Codex just got an upgrade. Introducing gpt-5.3-codex.',
        '',
        '  Choose how you\'d like Codex to proceed.',
        '',
        '› 1. Try new model',
        '  2. Use existing model'
      ].join('\n');

      let state = 'idle';
      const agent = {
        identity: { name: 'jazz-0', provider: 'openai' },
        role: 'reviewer',
        backend: 'codex',
        cwd: '/tmp',
        paneId: '%99',
        get state() { return state; },
        async alive() { return true; },
        async capture() { return pane; },
        async spawn() { state = 'spawned'; },
        async stop() { state = 'dormant'; },
        canTransition(target) {
          const transitions = {
            idle: ['spawned', 'dormant'],
            spawned: ['working', 'dormant'],
            working: ['dormant'],
            dormant: ['spawned']
          };
          return transitions[state]?.includes(target) ?? false;
        },
        transition(target) { state = target; }
      };

      const { Tmux } = await import('loreli/tmux');
      const origKeys = Tmux.prototype.keys;
      Tmux.prototype.keys = async function patchedKeys(target, ...keys) {
        for (const k of keys) keysSent.push(k);
      };

      try {
        await orch.spawn(agent);
        await new Promise(function wait(r) { setTimeout(r, 500); });

        assert.deepEqual(keysSent, ['Down', 'Enter'],
          'should send the diagnosis remedy keys (Down+Enter), not bare Enter');
      } finally {
        Tmux.prototype.keys = origKeys;
      }
    });

    it('detects invalid model name via FATAL_PATTERNS and degrades backend', async function invalidModelFatal() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 1 } });

      const backends = new BackendRegistry();
      backends.backends.set('codex', { cls: null, provider: 'openai' });
      backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });

      backends.oneshot = async function skipOneshot() {
        throw new Error('test: skip classify');
      };

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const pane = '■ {"error":{"message":"Invalid model name passed in model=gpt-5.3-codex"}}';
      const agent = stuckAgent('jazz-0', 'codex', pane);
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 500); });

      assert.equal(backends._failures.get('codex')?.count, 1,
        'should record failure for invalid model name');
      assert.equal(agent.state, 'dormant',
        'agent with invalid model should be transitioned to dormant');
    });

    it('detects API connection refused as fatal and degrades backend', async function connectionRefused() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 }, classify: { timeout: 1 } });

      const backends = new BackendRegistry();
      backends.backends.set('claude', { cls: null, provider: 'anthropic' });
      backends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });

      backends.oneshot = async function skipOneshot() {
        throw new Error('test: skip classify');
      };

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const pane = [
        '❯ Please continue working or report your status.',
        '  ⎿  Unable to connect to API (ConnectionRefused)',
        '     Retrying in 10 seconds… (attempt 9/10)',
        '',
        '✶ Sprouting… (22m 34s)'
      ].join('\n');

      const agent = stuckAgent('starscream-0', 'claude', pane);
      await orch.spawn(agent);

      await new Promise(function wait(r) { setTimeout(r, 500); });

      assert.equal(backends._failures.get('claude')?.count, 1,
        'should record failure for API connection refused');
      assert.equal(agent.state, 'dormant',
        'agent with connection failure should be transitioned to dormant');
    });

    it('skips check when agent has no backend property', async function noBackend() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 50 } });

      const backends = new BackendRegistry();

      const orch = new Orchestrator({
        hub: { pulls() { return []; } },
        identityRegistry: new Registry(),
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      // Agent without backend property — should not throw or record failure
      const agent = {
        identity: { name: 'test-0', provider: 'openai' },
        role: 'action',
        cwd: '/tmp',
        state: 'idle',
        async spawn() { this.state = 'spawned'; },
        async alive() { return false; },
        async stop() {}
      };

      await orch.spawn(agent);
      await new Promise(function wait(r) { setTimeout(r, 150); });

      assert.equal(backends._failures.size, 0,
        'should not record failure when agent has no backend property');
    });
  });
});
