/**
 * Scale handler tests — demand-driven agent scaling.
 *
 * Tests the orchestrator's scale() method that collects demand signals
 * from registered workflows, applies caps/cooldowns/prioritization,
 * and enlists agents to fill deficits.
 *
 * Uses a lightweight stub approach for workflows, hub, and backends.
 * The scaling logic is pure orchestration — it doesn't need real CLI
 * backends or GitHub API calls to validate.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Orchestrator } from '../src/index.js';
import { Registry, side } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Config } from 'loreli/config';

/**
 * Create a minimal stub hub that satisfies scaling's needs.
 *
 * @returns {object} Stub hub.
 */
function stubHub() {
  return {
    pulls: async function pulls() { return []; },
    issues: async function issues() { return []; },
    comments: async function comments() { return []; }
  };
}

/**
 * Create a stub workflow that returns a fixed demand signal.
 *
 * @param {string} role - Workflow role name.
 * @param {{workload: number, supply: number, deficit: number}} signal - Fixed demand.
 * @returns {object} Stub workflow instance.
 */
function stubWorkflow(role, signal = { workload: 0, supply: 0, deficit: 0 }) {
  return {
    constructor: { role },
    demand: async function demand() { return signal; }
  };
}

/**
 * Create an orchestrator wired for scale testing. Patches enlist()
 * to record calls instead of spawning real agents.
 *
 * @param {object} [opts] - Options.
 * @param {object} [opts.config] - Config overrides for scaling.
 * @param {object} [opts.hub] - Hub stub.
 * @returns {{orch: Orchestrator, enlisted: Array<{provider: string, role: string}>}}
 */
function setup(opts = {}) {
  const config = new Config();
  config.merge(opts.config ?? {});

  const registry = new Registry();
  const backends = new BackendRegistry();

  // Keep provider resolution deterministic for tests: avoid mutating
  // discovered backends from local machine state during scale().
  backends.backends.set('claude', { cls: null, provider: 'anthropic', binary: 'claude' });
  backends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
  backends.backends.set('cursor', { cls: null, provider: 'multi', binary: 'cursor-agent' });
  backends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });
  backends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
  backends.discovered.set('cursor', { name: 'cursor', provider: 'multi', binary: 'cursor-agent' });
  backends.discover = async function noop() {};

  const orch = new Orchestrator({
    hub: opts.hub ?? stubHub(),
    identityRegistry: registry,
    backendRegistry: backends,
    storage: { home: '/tmp' },
    config
  });

  // Track enlist() calls without actually spawning
  const enlisted = [];
  let counter = 0;
  orch.enlist = async function fakeEnlist(provider, role) {
    const name = `${role}-agent-${counter++}`;
    enlisted.push({ provider, role });
    // Register a fake agent so agents.size reflects reality
    orch.agents.set(name, {
      identity: { name, provider },
      role,
      state: 'spawned'
    });
    return { identity: { name, provider }, role };
  };

  return { orch, enlisted };
}

describe('Orchestrator', { concurrency: 1 }, function orchestratorScaleSuite() {
  describe('#scale()', function scaleSuite() {

    it('returns empty when no workflows are registered', async function noWorkflows() {
      const { orch } = setup();
      const result = await orch.scale('owner/repo');
      assert.deepEqual(result, []);
    });

    it('returns empty when all deficits are zero', async function noDeficit() {
      const { orch, enlisted } = setup();
      orch.workflows.set('action', stubWorkflow('action', { workload: 0, supply: 0, deficit: 0 }));
      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 2, supply: 2, deficit: 0 }));

      const result = await orch.scale('owner/repo');
      assert.deepEqual(result, []);
      assert.equal(enlisted.length, 0);
    });

    it('spawns agents to fill deficit', async function fillsDeficit() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 8, maxPerTick: 4, cooldown: 0 } }
      });

      orch.workflows.set('action', stubWorkflow('action', { workload: 2, supply: 0, deficit: 2 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 2);
      assert.equal(enlisted.length, 2);
      assert.ok(result.every(function isAction(s) { return s.role === 'action'; }));
    });

    it('respects maxPerTick cap', async function maxPerTickCap() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 2, cooldown: 0, maxPerRole: { action: 5 } } }
      });

      orch.workflows.set('action', stubWorkflow('action', { workload: 5, supply: 0, deficit: 5 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 2, 'should cap at maxPerTick=2');
      assert.equal(enlisted.length, 2);
    });

    it('respects global maxAgents cap', async function globalCap() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 3, maxPerTick: 10, cooldown: 0 } }
      });

      // Pre-fill 2 agents
      orch.agents.set('existing-1', { identity: { name: 'existing-1' }, role: 'action', state: 'working' });
      orch.agents.set('existing-2', { identity: { name: 'existing-2' }, role: 'action', state: 'working' });

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 5, supply: 0, deficit: 5 }));

      const result = await orch.scale('owner/repo');
      // Only 1 slot left (3 max - 2 existing)
      assert.equal(result.length, 1);
      assert.equal(enlisted.length, 1);
    });

    it('excludes dormant agents from global cap count', async function dormantExcluded() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 2, maxPerTick: 10, cooldown: 0 } }
      });

      // 2 agents but one is dormant
      orch.agents.set('live-1', { identity: { name: 'live-1' }, role: 'action', state: 'working' });
      orch.agents.set('dead-1', { identity: { name: 'dead-1' }, role: 'risk', state: 'dormant' });

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      const result = await orch.scale('owner/repo');
      // Only 1 live agent, cap is 2 — 1 slot available
      assert.equal(result.length, 1);
      assert.equal(enlisted.length, 1);
    });

    it('skips entirely when at global cap', async function atGlobalCap() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 2, maxPerTick: 10, cooldown: 0 } }
      });

      orch.agents.set('a1', { identity: { name: 'a1' }, role: 'action', state: 'working' });
      orch.agents.set('a2', { identity: { name: 'a2' }, role: 'action', state: 'working' });

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 3, supply: 0, deficit: 3 }));

      const result = await orch.scale('owner/repo');
      assert.deepEqual(result, []);
      assert.equal(enlisted.length, 0);
    });

    it('respects per-role maxPerRole cap', async function perRoleCap() {
      const { orch, enlisted } = setup({
        config: {
          scaling: {
            maxAgents: 10, maxPerTick: 10, cooldown: 0,
            maxPerRole: { action: 1 }
          }
        }
      });

      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });

      orch.workflows.set('action', stubWorkflow('action', { workload: 5, supply: 1, deficit: 4 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 0, 'should skip — already at role cap');
    });

    it('counts all live agents of role for maxPerRole cap, not signal.supply', async function perRoleCapCountsLive() {
      const { orch, enlisted } = setup({
        config: {
          scaling: {
            maxAgents: 10, maxPerTick: 10, cooldown: 0,
            maxPerRole: { reviewer: 2 }
          }
        }
      });

      // 2 reviewer agents exist — both assigned to PRs, so the workflow
      // reports supply=0 (they're busy). But the role cap is 2, and
      // we already HAVE 2 live reviewer agents. scale() must not spawn more.
      orch.agents.set('rev-0', {
        identity: { name: 'rev-0', provider: 'anthropic' },
        role: 'reviewer',
        state: 'working'
      });
      orch.agents.set('rev-1', {
        identity: { name: 'rev-1', provider: 'anthropic' },
        role: 'reviewer',
        state: 'working'
      });

      orch.workflows.set('review', stubWorkflow('reviewer', { workload: 4, supply: 0, deficit: 2 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 0,
        'must not spawn reviewers — 2 live agents already at maxPerRole cap');
      assert.equal(enlisted.length, 0);
    });

    it('enforces cooldown between spawns for the same role', async function cooldownEnforced() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 60000 } }
      });

      // Simulate a recent spawn
      orch._lastSpawn.set('action', Date.now() - 10000); // 10s ago, cooldown is 60s

      orch.workflows.set('action', stubWorkflow('action', { workload: 3, supply: 0, deficit: 3 }));

      const result = await orch.scale('owner/repo');
      assert.deepEqual(result, [], 'should skip — cooldown active');
      assert.equal(enlisted.length, 0);
    });

    it('allows spawns after cooldown expires', async function cooldownExpired() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 1000 } }
      });

      // Simulate an old spawn
      orch._lastSpawn.set('action', Date.now() - 5000); // 5s ago, cooldown is 1s

      orch.workflows.set('action', stubWorkflow('action', { workload: 1, supply: 0, deficit: 1 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 1);
      assert.equal(enlisted.length, 1);
    });

    it('prioritizes reviewer over action', async function priorityOrder() {
      const { orch, enlisted } = setup({
        config: {
          scaling: { maxAgents: 10, maxPerTick: 1, cooldown: 0 }
        }
      });

      // Both have deficit, but reviewer should go first with maxPerTick=1
      orch.workflows.set('action', stubWorkflow('action', { workload: 5, supply: 0, deficit: 5 }));
      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 2, supply: 0, deficit: 2 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 1);
      assert.equal(result[0].role, 'reviewer', 'reviewer should be prioritized over action');
    });

    it('prioritizes risk over action but after reviewer', async function riskPriority() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 2, cooldown: 0 } }
      });

      orch.workflows.set('action', stubWorkflow('action', { workload: 5, supply: 0, deficit: 5 }));
      orch.workflows.set('risk', stubWorkflow('risk', { workload: 3, supply: 0, deficit: 3 }));

      const result = await orch.scale('owner/repo');
      // Risk is higher priority than action, so risk spawns first
      assert.equal(result[0].role, 'risk');
    });

    it('records _lastSpawn timestamp after successful spawn', async function recordsTimestamp() {
      const { orch } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } }
      });

      orch.workflows.set('action', stubWorkflow('action', { workload: 1, supply: 0, deficit: 1 }));

      const before = Date.now();
      await orch.scale('owner/repo');
      const after = Date.now();

      const ts = orch._lastSpawn.get('action');
      assert.ok(ts >= before && ts <= after, '_lastSpawn should be recorded');
    });

    it('handles demand() errors gracefully', async function demandError() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } }
      });

      orch.workflows.set('action', {
        demand: async function demand() { throw new Error('boom'); }
      });
      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      // Should not throw, should still process reviewer
      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 1);
      assert.equal(result[0].role, 'reviewer');
    });

    it('handles enlist() errors gracefully', async function enlistError() {
      const config = new Config();
      config.merge({ scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } });
      const registry = new Registry();
      const backends = new BackendRegistry();
      backends.backends.set('fake', { cls: null, provider: 'anthropic' });
      backends.discovered.set('fake', { name: 'fake', provider: 'anthropic', binary: 'fake' });

      const orch = new Orchestrator({
        hub: stubHub(),
        identityRegistry: registry,
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      orch.enlist = async function failingEnlist() { throw new Error('spawn failed'); };
      orch.workflows.set('action', stubWorkflow('action', { workload: 2, supply: 0, deficit: 2 }));

      // Should not throw
      const result = await orch.scale('owner/repo');
      assert.deepEqual(result, []);
    });

    it('spawns reviewer on the opposite side of action agents', async function crossProvider() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } }
      });

      // Pre-register an action agent on the yin side (anthropic)
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'anthropic' },
        role: 'action',
        state: 'working'
      });

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      await orch.scale('owner/repo');
      assert.equal(enlisted.length, 1);

      // The reviewer should be spawned with the opposite provider (yang/openai)
      const spawned = enlisted[0];
      assert.equal(spawned.role, 'reviewer');
      assert.notEqual(side(spawned.provider), side('anthropic'),
        'reviewer must be on the opposite side of the action agent');
    });

    it('spawns risk agent on the opposite side of action agents', async function crossProviderRisk() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } }
      });

      // Pre-register an action agent on the yang side (openai)
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });

      orch.workflows.set('risk', stubWorkflow('risk', { workload: 1, supply: 0, deficit: 1 }));

      await orch.scale('owner/repo');
      assert.equal(enlisted.length, 1);

      const spawned = enlisted[0];
      assert.equal(spawned.role, 'risk');
      assert.notEqual(side(spawned.provider), side('openai'),
        'risk agent must be on the opposite side of the action agent');
    });

    it('falls back to same-side reviewer spawn when no opposing-side provider exists', async function noOppositeProvider() {
      // Only register a yang (openai) backend — no yin backend available.
      // Stub discover() to prevent real system backends from being added.
      const config = new Config();
      config.merge({ scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } });
      const registry = new Registry();
      const backends = new BackendRegistry();
      backends.backends.set('fake-yang', { cls: null, provider: 'openai' });
      backends.discovered.set('fake-yang', { name: 'fake-yang', provider: 'openai', binary: 'fake' });
      backends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub: stubHub(),
        identityRegistry: registry,
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const enlisted = [];
      orch.enlist = async function fakeEnlist(provider, role) {
        enlisted.push({ provider, role });
        const name = `${role}-agent-0`;
        orch.agents.set(name, { identity: { name, provider }, role, state: 'spawned' });
        return { identity: { name, provider }, role };
      };

      // Action agent is openai (yang) — reviewer needs yin (anthropic)
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 1, 'should spawn one fallback reviewer');
      assert.equal(enlisted.length, 1, 'enlist should be called once');
      assert.equal(enlisted[0].provider, 'openai',
        'fallback reviewer should use the only available provider');
      assert.equal(enlisted[0].role, 'reviewer');
    });

    it('falls back to same-side risk spawn when no opposing-side provider exists', async function noOppositeProviderRisk() {
      const config = new Config();
      config.merge({ scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } });
      const registry = new Registry();
      const backends = new BackendRegistry();
      backends.backends.set('fake-yin', { cls: null, provider: 'anthropic' });
      backends.discovered.set('fake-yin', { name: 'fake-yin', provider: 'anthropic', binary: 'fake' });
      backends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub: stubHub(),
        identityRegistry: registry,
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const enlisted = [];
      orch.enlist = async function fakeEnlist(provider, role) {
        enlisted.push({ provider, role });
        const name = `${role}-agent-0`;
        orch.agents.set(name, { identity: { name, provider }, role, state: 'spawned' });
        return { identity: { name, provider }, role };
      };

      // Action agent is anthropic (yin) — risk needs yang (openai)
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'anthropic' },
        role: 'action',
        state: 'working'
      });

      orch.workflows.set('risk', stubWorkflow('risk', { workload: 1, supply: 0, deficit: 1 }));

      const result = await orch.scale('owner/repo');
      assert.equal(result.length, 1, 'should spawn one fallback risk agent');
      assert.equal(enlisted.length, 1, 'enlist should be called once');
      assert.equal(enlisted[0].provider, 'anthropic',
        'fallback risk agent should use the only available provider');
      assert.equal(enlisted[0].role, 'risk');
    });

    it('falls back to cursor-openai when codex is degraded', async function degradedFallback() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } }
      });

      // Pre-register action agent on yin side — reviewer must be yang
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'cursor-anthropic' },
        role: 'action',
        state: 'working'
      });

      // Mark the codex backend as degraded (simulates budget exhaustion)
      orch.backendRegistry.recordFailure('codex');
      orch.backendRegistry.recordFailure('codex');

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      await orch.scale('owner/repo');
      assert.equal(enlisted.length, 1);

      // With codex degraded, scale() should pick cursor-openai instead of openai
      const spawned = enlisted[0];
      assert.equal(spawned.role, 'reviewer');
      assert.equal(spawned.provider, 'cursor-openai',
        'should fall back to cursor-openai when codex is degraded');
    });

    it('falls back to cursor-anthropic when claude is degraded', async function degradedFallbackClaude() {
      const config = new Config();
      config.merge({ scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } });
      const registry = new Registry();
      const backends = new BackendRegistry();

      backends.backends.set('fake-yang', { cls: null, provider: 'openai' });
      backends.backends.set('fake-yin', { cls: null, provider: 'anthropic' });
      backends.backends.set('fake-cursor', { cls: null, provider: 'multi' });
      backends.discovered.set('fake-yang', { name: 'fake-yang', provider: 'openai', binary: 'fake' });
      backends.discovered.set('fake-yin', { name: 'fake-yin', provider: 'anthropic', binary: 'fake' });
      backends.discovered.set('fake-cursor', { name: 'fake-cursor', provider: 'multi', binary: 'fake' });
      backends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub: stubHub(),
        identityRegistry: registry,
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const enlisted = [];
      let counter = 0;
      orch.enlist = async function fakeEnlist(provider, role) {
        const name = `${role}-agent-${counter++}`;
        enlisted.push({ provider, role });
        orch.agents.set(name, { identity: { name, provider }, role, state: 'spawned' });
        return { identity: { name, provider }, role };
      };

      // Action agent on yang side — reviewer must be yin (anthropic)
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });

      // Mark anthropic backend as degraded
      backends.recordFailure('fake-yin');
      backends.recordFailure('fake-yin');

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      await orch.scale('owner/repo');
      assert.equal(enlisted.length, 1);
      assert.equal(enlisted[0].provider, 'cursor-anthropic',
        'should fall back to cursor-anthropic when anthropic backend is degraded');
    });

    it('skips fallback when no cursor backend available', async function noCursorFallback() {
      const config = new Config();
      config.merge({ scaling: { maxAgents: 10, maxPerTick: 5, cooldown: 0 } });
      const registry = new Registry();
      const backends = new BackendRegistry();

      // Only yang backend, no cursor
      backends.backends.set('fake-yang', { cls: null, provider: 'openai' });
      backends.backends.set('fake-yin', { cls: null, provider: 'anthropic' });
      backends.discovered.set('fake-yang', { name: 'fake-yang', provider: 'openai', binary: 'fake' });
      backends.discovered.set('fake-yin', { name: 'fake-yin', provider: 'anthropic', binary: 'fake' });
      backends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub: stubHub(),
        identityRegistry: registry,
        backendRegistry: backends,
        storage: { home: '/tmp' },
        config
      });

      const enlisted = [];
      let counter = 0;
      orch.enlist = async function fakeEnlist(provider, role) {
        const name = `${role}-agent-${counter++}`;
        enlisted.push({ provider, role });
        orch.agents.set(name, { identity: { name, provider }, role, state: 'spawned' });
        return { identity: { name, provider }, role };
      };

      // Action agent on yin — reviewer needs yang (openai)
      orch.agents.set('act-0', {
        identity: { name: 'act-0', provider: 'anthropic' },
        role: 'action',
        state: 'working'
      });

      // Mark yang backend as degraded — but no cursor fallback available
      backends.recordFailure('fake-yang');
      backends.recordFailure('fake-yang');

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));

      await orch.scale('owner/repo');
      // Should still try with the original provider — degraded is a hint, not a hard block
      assert.equal(enlisted.length, 1);
      assert.equal(enlisted[0].provider, 'openai',
        'should proceed with original provider when no fallback exists');
    });

    it('combines multiple role deficits within tick budget', async function multiRole() {
      const { orch, enlisted } = setup({
        config: { scaling: { maxAgents: 10, maxPerTick: 4, cooldown: 0 } }
      });

      orch.workflows.set('reviewer', stubWorkflow('reviewer', { workload: 1, supply: 0, deficit: 1 }));
      orch.workflows.set('action', stubWorkflow('action', { workload: 2, supply: 0, deficit: 2 }));

      const result = await orch.scale('owner/repo');
      // reviewer (1) + action (2) = 3, all within budget of 4
      assert.equal(result.length, 3);

      const roles = result.map(function role(s) { return s.role; });
      assert.equal(roles.filter(function isRev(r) { return r === 'reviewer'; }).length, 1);
      assert.equal(roles.filter(function isAct(r) { return r === 'action'; }).length, 2);
    });
  });
});
