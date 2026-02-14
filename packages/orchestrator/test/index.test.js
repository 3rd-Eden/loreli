/**
 * Orchestrator tests — generic agent lifecycle coordination.
 *
 * Tests the EventEmitter-based orchestrator that manages agent
 * spawn/shutdown/kill, reactor polling, stall detection, and
 * activity tracking. Contains zero role-specific logic.
 *
 * Uses real BackendRegistry.discover() to find available CLI backends
 * (claude, codex, etc.) and creates real agent instances. Tests that
 * need agents skip when no backends are available on PATH.
 *
 * IMPORTANT: Sequential execution is required at two levels:
 *  - `--test-concurrency=1` in package.json (file-level, prevents
 *    multiple test files from sharing the tmux server concurrently)
 *  - `{ concurrency: 1 }` on the top-level describe (within-file,
 *    propagates to all child describes and tests)
 *
 * All tests share a single `loreli-test` tmux session, and
 * `resetTestSession()` kills the entire session in beforeEach.
 * Concurrent describes would destroy each other's agent panes.
 * This is a test isolation concern, not a production bug — the
 * production session is never wholesale killed during operation.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { Orchestrator } from '../src/index.js';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import {
  createAgent, skipWithoutBackends, resetTestSession, killTestSession
} from 'loreli/test-utils';

describe('Orchestrator', { concurrency: 1 }, function orchestratorSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;

  after(async function suiteTeardown() {
    await killTestSession();
  });

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-orch-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  // ── EventEmitter ──────────────────────────────────────

  describe('EventEmitter', function emitterSuite() {
    it('extends EventEmitter', function extendsEmitter() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      assert.ok(orch instanceof EventEmitter);
    });

    it('emits spawned event when agent is spawned', async function emitsSpawned(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const events = [];
      orch.on('spawned', function handler(evt) { events.push(evt); });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      assert.equal(events.length, 1);
      assert.equal(events[0].name, agent.identity.name);
      assert.equal(events[0].role, 'action');
      assert.equal(events[0].provider, agent.identity.provider);

      await orch.kill(agent.identity.name);
    });

    it('emits removed event on kill', async function emitsRemovedOnKill(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const events = [];
      orch.on('removed', function handler(evt) { events.push(evt); });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      await orch.kill(agent.identity.name);

      assert.equal(events.length, 1);
      assert.equal(events[0].name, agent.identity.name);
      assert.equal(events[0].reason, 'killed');
    });

    it('emits removed event on shutdown', async function emitsRemovedOnShutdown(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ timeouts: { shutdown: 5000, poll: 500 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const events = [];
      orch.on('removed', function handler(evt) { events.push(evt); });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      await orch.shutdown(agent.identity.name);

      assert.equal(events.length, 1);
      assert.equal(events[0].name, agent.identity.name);
      assert.equal(events[0].reason, 'shutdown');
    });
  });

  // ── Lifecycle ───────────────────────────────────────────

  describe('lifecycle', function lifecycle() {
    it('constructs with required dependencies', function constructs() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      assert.ok(orch);
      assert.equal(orch.sessionId, null);
      assert.equal(orch.stallTimeout, 600000);
    });

    it('init sets session ID and config', async function initSetsSession() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.init('test-session', { repo: 'owner/repo' });
      assert.equal(orch.sessionId, 'test-session');
      assert.equal(orch.config.repo, 'owner/repo');
    });

    it('uses custom stall timeout from config', function customStall() {
      const config = new Config();
      config.merge({ timeouts: { stall: 300000 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      assert.equal(orch.stallTimeout, 300000);
    });

    it('spawn registers a real agent', async function spawnRegisters(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      assert.ok(orch.agents.has(agent.identity.name));

      await orch.kill(agent.identity.name);
    });

    it('kill removes agent and releases identity', async function killWorks(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      await orch.kill(agent.identity.name);
      assert.equal(orch.agents.has(agent.identity.name), false);
    });

    it('kill throws for unknown agent', async function killThrows() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await assert.rejects(() => orch.kill('nope'), { message: /not found/ });
    });

    it('shutdown stops a real agent', async function shutdownGraceful(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ timeouts: { shutdown: 5000, poll: 500 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      await orch.shutdown(agent.identity.name);
      assert.equal(orch.agents.has(agent.identity.name), false);
    });

    it('shutdown throws for unknown agent', async function shutdownThrows() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await assert.rejects(() => orch.shutdown('nope'), { message: /not found/ });
    });
  });

  // ── Shutdown Protocol ──────────────────────────────────

  describe('#shutdown (structured protocol)', function shutdownProtocol() {
    it('returns acknowledged and removes agent', async function shutdownRemovesAgent(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ timeouts: { shutdown: 5000, poll: 500 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      const result = await orch.shutdown(agent.identity.name);
      assert.equal(typeof result.acknowledged, 'boolean');
      assert.equal(orch.agents.has(agent.identity.name), false);
    });

    it('shuts down multiple agents independently', async function shutdownMultiple(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ timeouts: { shutdown: 5000, poll: 500 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const a1 = await createAgent(backends, registry, 'action', 'openai');
      const a2 = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(a1);
      await orch.spawn(a2);

      await orch.shutdown(a1.identity.name);
      await orch.shutdown(a2.identity.name);
      assert.equal(orch.agents.size, 0);
    });
  });

  // ── Spawn Rollback ────────────────────────────────────

  describe('#spawn (rollback)', function spawnRollback() {
    it('rolls back agent registration on spawn failure', async function rollbackRegistration(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');

      // Sabotage spawn to fail — this tests the orchestrator's
      // rollback logic, not the agent itself
      agent.spawn = async function failingSpawn() { throw new Error('boom'); };

      await assert.rejects(() => orch.spawn(agent), { message: /boom/ });
      assert.equal(orch.agents.size, 0, 'agent map should be empty after rollback');
      assert.equal(orch._lastActivity.size, 0, 'activity map should be empty after rollback');
    });
  });

  // ── Cross-Provider Pairing ─────────────────────────────

  describe('#pair (cross-provider)', function pairSuite() {
    it('returns opposing-provider reviewer', async function pairCross(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(action);
      await orch.spawn(reviewer);

      const result = orch.pair(action, [reviewer]);
      assert.ok(result, 'should find the opposing-provider reviewer');
      assert.equal(result.identity.provider, 'anthropic');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('returns null when only same-provider reviewers exist', async function pairSameProvider(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      await orch.spawn(action);
      await orch.spawn(reviewer);

      const result = orch.pair(action, [reviewer]);
      assert.equal(result, null, 'same-provider reviewer should not match');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('returns null when reviewer list is empty', function pairEmpty() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const id = registry.acquire('transformers', 'openai');
      const result = orch.pair({ identity: id }, []);
      assert.equal(result, null);
    });
  });

  // ── Enlist ─────────────────────────────────────────────

  describe('#enlist (auto-spawn)', function enlistSuite() {
    it('spawns a new agent for the requested provider and role', async function enlistSpawns(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const existing = await createAgent(backends, registry, 'action', 'openai');
      await orch.spawn(existing);

      const enlisted = await orch.enlist('anthropic', 'reviewer');
      assert.ok(enlisted, 'should return an agent');
      assert.equal(enlisted.identity.provider, 'anthropic');
      assert.equal(enlisted.role, 'reviewer');
      assert.ok(orch.agents.has(enlisted.identity.name), 'should be registered');

      await orch.kill(existing.identity.name);
      await orch.kill(enlisted.identity.name);
    });
  });

  // ── Activity Tracking ─────────────────────────────────

  describe('#activity', function activitySuite() {
    it('records heartbeat timestamp for agent', async function recordsHeartbeat(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const before = new Date().toISOString();
      orch.activity(agent.identity.name);
      const after = new Date().toISOString();

      const ts = orch._lastActivity.get(agent.identity.name);
      assert.ok(ts >= before, 'activity timestamp should be at or after the call');
      assert.ok(ts <= after, 'activity timestamp should be at or before now');

      await orch.kill(agent.identity.name);
    });

    it('spawn sets initial activity timestamp', async function spawnSetsActivity(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      assert.ok(orch._lastActivity.has(agent.identity.name), 'should have activity entry');
      await orch.kill(agent.identity.name);
    });
  });

  // ── Reactor ────────────────────────────────────────────

  describe('reactor', function reactorSuite() {
    it('register adds handler and tick calls it', async function registerAndTick() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const calls = [];
      orch.register('test-handler', async function handler(repo) {
        calls.push(repo);
      });

      await orch.tick('owner/repo');
      assert.equal(calls.length, 1);
      assert.equal(calls[0], 'owner/repo');
    });

    it('tick calls multiple handlers in order', async function tickMultiple() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const order = [];
      orch.register('first', async function first() { order.push('a'); });
      orch.register('second', async function second() { order.push('b'); });

      await orch.tick('owner/repo');
      assert.deepEqual(order, ['a', 'b']);
    });

    it('tick survives handler errors without stopping', async function tickSurvivesErrors() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const calls = [];
      orch.register('failing', async function failing() { throw new Error('boom'); });
      orch.register('healthy', async function healthy() { calls.push('ok'); });

      await orch.tick('owner/repo');
      assert.equal(calls.length, 1, 'healthy handler should still run');
    });

    it('watch starts and unwatch stops the polling interval', function watchUnwatch() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      orch.watch('owner/repo');
      assert.ok(orch._watchHandle, 'watch should set an interval');
      assert.equal(orch._watchHandle.hasRef(), false, 'watch timer should be unrefd');

      orch.unwatch();
      assert.equal(orch._watchHandle, null, 'unwatch should clear the interval');
    });

    it('watch is idempotent', function watchIdempotent() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      orch.watch('owner/repo');
      const handle = orch._watchHandle;
      orch.watch('owner/repo');
      assert.equal(orch._watchHandle, handle, 'handle should not change on second call');
      orch.unwatch();
    });

    it('watch stores the repo for later tick calls', function watchStoresRepo() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      orch.watch('owner/repo');
      assert.equal(orch.repo, 'owner/repo');
      orch.unwatch();
    });
  });

  // ── Monitor (Stall Detection) ──────────────────────────

  describe('monitor', function monitorSuite() {
    it('monitor starts and stops stall detection', function monitorStartStop() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.monitor();
      assert.ok(orch._monitorHandle, 'monitor should set an interval');
      orch.stopMonitor();
      assert.equal(orch._monitorHandle, null, 'stopMonitor should clear the interval');
    });

    it('monitor timer is unrefd so it does not keep the process alive', function monitorUnref() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.monitor();
      assert.ok(orch._monitorHandle, 'monitor handle should exist');
      assert.equal(orch._monitorHandle.hasRef(), false, 'monitor timer should be unrefd');
      orch.stopMonitor();
    });

    it('idempotent — calling monitor twice does not create duplicate intervals', function monitorIdempotent() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.monitor();
      const handle = orch._monitorHandle;
      orch.monitor();
      assert.equal(orch._monitorHandle, handle, 'handle should not change on second call');
      orch.stopMonitor();
    });

    it('tier 1: emits stall event with nudge severity', async function tier1Nudge(t) {
      if (await skipWithoutBackends(t, backends)) return;

      // Use a realistic stall timeout (2s) so that setInterval jitter
      // doesn't push elapsed past the tier 2 boundary (4s).
      const config = new Config();
      config.merge({ timeouts: { stall: 2000 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Set last activity to 2.5s ago — firmly in tier 1 (> 2s)
      // but well below tier 2 (> 4s).
      orch._lastActivity.set(agent.identity.name, new Date(Date.now() - 2500).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      // Monitor interval = min(stallTimeout/2, 60000) = 1000ms.
      await new Promise(function wait(r) { setTimeout(r, 1500); });
      orch.stopMonitor();

      assert.ok(events.length >= 1, 'Should have emitted at least one stall event');
      assert.equal(events[0].severity, 'nudge');
      assert.equal(events[0].name, agent.identity.name);

      await orch.kill(agent.identity.name);
    });

    it('tier 3: emits stall event with critical severity and kills agent', async function tier3Critical(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ timeouts: { stall: 1000 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Set last activity to 4s ago — past tier 3 boundary (3x = 3s)
      orch._lastActivity.set(agent.identity.name, new Date(Date.now() - 4000).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 1500); });
      orch.stopMonitor();

      const critical = events.find(function isCritical(e) { return e.severity === 'critical'; });
      assert.ok(critical, 'Should have emitted a critical stall event');

      // Agent should have been killed by tier 3
      assert.equal(orch.agents.has(agent.identity.name), false, 'agent should be removed after tier 3');
    });
  });

  // reassign() tests moved to packages/action/test/index.test.js —
  // reassign is now an action-specific concern.
});
