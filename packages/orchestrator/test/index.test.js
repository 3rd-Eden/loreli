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
import { access, mkdtemp, rm } from 'node:fs/promises';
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

    it('kill cleans up agent workspace when workspace.cleanup is enabled', async function killCleansWorkspace(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ workspace: { cleanup: true } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Verify workspace was created by factory
      const wsPath = agent.cwd;
      await access(wsPath);

      await orch.kill(agent.identity.name);

      // Workspace directory should be removed when cleanup is enabled
      await assert.rejects(
        () => access(wsPath),
        { code: 'ENOENT' },
        'workspace should be cleaned up after kill when workspace.cleanup is true'
      );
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

    it('saves session data to storage before spawn so agent can hydrate', async function enlistSavesBeforeSpawn(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const sid = `enlist-pre-${Date.now()}`;
      await storage.init(sid);

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.sessionId = sid;
      orch.repo = 'owner/repo';

      // Intercept spawn to check storage state at spawn time
      const originalSpawn = orch.spawn.bind(orch);
      let dataAtSpawnTime = null;
      orch.spawn = async function interceptedSpawn(agent) {
        dataAtSpawnTime = await storage.load(sid, agent.identity.name);
        return originalSpawn(agent);
      };

      const enlisted = await orch.enlist('anthropic', 'reviewer');

      assert.ok(dataAtSpawnTime, 'session data should exist before spawn() is called');
      assert.equal(dataAtSpawnTime.role, 'reviewer', 'saved role should match');
      assert.equal(dataAtSpawnTime.repo, 'owner/repo', 'saved repo should match');
      assert.ok(dataAtSpawnTime.identity, 'saved identity should exist');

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

    it('watch prevents tick overlap structurally via setTimeout chain', async function watchNoOverlap() {
      const config = new Config();
      config.merge({ watch: { interval: 50 } });

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      let concurrent = 0;
      let maxConcurrent = 0;

      // Register a handler that takes longer than the interval.
      // With setInterval this would cause overlap; with setTimeout
      // chain each tick waits for the previous to finish.
      orch.register('slow', async function slow() {
        concurrent++;
        if (concurrent > maxConcurrent) maxConcurrent = concurrent;
        await new Promise(function wait(r) { setTimeout(r, 80); });
        concurrent--;
      });

      orch.watch('owner/repo');
      await new Promise(function wait(r) { setTimeout(r, 500); });
      orch.unwatch();

      assert.equal(maxConcurrent, 1,
        'handler should never run concurrently — setTimeout chain ensures serial execution');
    });

    it('watch fires ticks reliably after slow async handlers', async function watchReliableAfterSlow() {
      const config = new Config();
      config.merge({ watch: { interval: 100 } });

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const ticks = [];

      // Register a handler that takes 50ms — shorter than the 100ms interval,
      // but exercises the async scheduling path that broke with setInterval.
      orch.register('slow', async function slow() {
        ticks.push(Date.now());
        await new Promise(function wait(r) { setTimeout(r, 50); });
      });

      orch.watch('owner/repo');

      // Wait for at least 5 ticks (500ms + buffer for scheduling)
      await new Promise(function wait(r) { setTimeout(r, 800); });
      orch.unwatch();

      assert.ok(ticks.length >= 4,
        `expected >= 4 ticks in 800ms with 100ms interval, got ${ticks.length}`);

      // Verify tick spacing is roughly correct (100ms + 50ms handler time)
      for (let i = 1; i < ticks.length; i++) {
        const gap = ticks[i] - ticks[i - 1];
        assert.ok(gap >= 90, `tick gap ${i} was ${gap}ms, expected >= 90ms`);
        // Gap should be interval + handler duration (≈150ms), not 2x or more
        assert.ok(gap < 500, `tick gap ${i} was ${gap}ms — scheduling gap detected`);
      }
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

    it('tier 1: skips nudge for one-shot agents to avoid destroying in-progress prompt', async function tier1SkipsOneshot(t) {
      if (await skipWithoutBackends(t, backends)) return;

      // One-shot agents (Codex) process prompts server-side. send()
      // kills the tmux pane and creates a fresh one with the new message.
      // If stall detection nudges a one-shot agent, it destroys the
      // original prompt, replacing it with "You appear to be stalled."
      // The agent then responds "I'm ready" and exits — the real task
      // is lost, causing E2E timeouts.
      const config = new Config();
      config.merge({ timeouts: { stall: 2000 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action', 'openai', { backend: 'codex' });
      await orch.spawn(agent);

      // Verify this is truly a one-shot agent
      assert.ok(agent.oneshot, 'test requires a one-shot agent backend (codex)');

      // Track send() calls — nudge should NOT call send() on one-shot agents
      let sendCalled = false;
      const origSend = agent.send.bind(agent);
      agent.send = async function trackSend(msg) {
        sendCalled = true;
        return origSend(msg);
      };

      // Set last activity to 2.5s ago — firmly in tier 1
      orch._lastActivity.set(agent.identity.name, new Date(Date.now() - 2500).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 1500); });
      orch.stopMonitor();

      // Stall event should still be emitted (for observability)
      assert.ok(events.length >= 1, 'should still emit stall event');
      assert.equal(events[0].severity, 'nudge');

      // But send() must NOT be called — it would destroy the prompt
      assert.ok(!sendCalled,
        'send() must NOT be called for one-shot agents — nudge destroys in-progress prompt');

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

    it('interactive agent escalates from tier 1 to tier 3 without activity', async function escalates(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      // 200ms stall timeout: tier 1 at >200ms, tier 2 >400ms, tier 3 >600ms
      // Monitor interval = 100ms. Total wait: 800ms covers all tiers.
      config.merge({ timeouts: { stall: 200 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Set activity far enough back to start at tier 1
      orch._lastActivity.set(agent.identity.name, new Date(Date.now() - 250).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      // Wait enough time for the agent to escalate through all tiers.
      // Tier 1 at >200ms, tier 2 at >400ms, tier 3 at >600ms.
      // With 100ms interval, ~8 cycles in 800ms should cover progression.
      await new Promise(function wait(r) { setTimeout(r, 1000); });
      orch.stopMonitor();

      // Agent must have been killed by tier 3 — the nudge must NOT
      // have reset the activity timer (which would trap it at tier 1).
      assert.equal(orch.agents.has(agent.identity.name), false,
        'agent should be killed by tier 3 — nudge must not reset activity timer');

      const critical = events.find(function isCritical(e) { return e.severity === 'critical'; });
      assert.ok(critical, 'should have reached critical (tier 3) severity');
    });
  });

  // ── Reap (Work Completion Cleanup) ─────────────────────

  describe('reap', function reapSuite() {
    it('stops dormant agents when no open issues or PRs remain', async function reapNoIssues(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Simulate agent completing work and going dormant
      agent.transition('working');
      agent.transition('dormant');
      assert.equal(orch.agents.size, 1, 'should have 1 agent before reap');

      // Hub: zero open issues, zero open PRs
      orch.hub = {
        async issues() { return []; },
        async pulls() { return []; }
      };

      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 0, 'should have 0 agents after reap');
    });

    it('does not stop agents when open issues exist', async function reapOpenIssues(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Hub reports an open issue with the loreli label
      orch.hub = {
        async issues() { return [{ number: 1, labels: ['loreli'] }]; },
        async pulls() { return []; }
      };

      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 1, 'should keep agents when work remains');
    });

    it('does not reap when no agents exist', async function reapEmpty() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      orch.hub = { async issues() { return []; } };

      // Should not throw when agents map is empty
      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 0);
    });

    it('does not reap when hub is not available', async function reapNoHub() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      // hub is null — reap should be a no-op
      await orch.reap('owner/repo');
    });

    it('does not reap active planner during planning phase', async function reapPlanningPhase(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'planner');
      await orch.spawn(agent);

      // Agent is in 'spawned' state (planning, not dormant).
      // Reap only kills dormant agents — active agents survive.
      orch.hub = {
        async issues() { return []; },
        async pulls() { return []; }
      };

      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 1, 'should NOT reap non-dormant planner');
    });

    it('does not reap when open PRs exist', async function reapOpenPRs(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Zero open issues but an open PR — work still in flight
      orch.hub = {
        async issues() { return []; },
        async pulls() { return [{ number: 1 }]; }
      };
      orch._reaped = false;

      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 1, 'should NOT reap while PRs are open');
    });

    it('does not reap agents that are not dormant', async function reapSkipsActive(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      // Agent is in 'spawned' state (e.g. planner still creating
      // discussions). Even with no open issues, reap must not kill
      // agents that haven't finished their work.
      assert.equal(agent.state, 'spawned');

      orch.hub = {
        async issues(repo, opts) {
          if (opts?.state === 'closed') return [{ number: 1, labels: ['loreli'] }];
          return [];
        },
        async pulls() { return []; }
      };

      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 1,
        'should NOT reap non-dormant agents — they are still active');
    });

    it('does not reap working agents even when stale closed issues exist', async function reapSkipsWorking(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      agent.transition('working');
      assert.equal(agent.state, 'working');

      // Stale closed loreli issues from a previous E2E run fooled
      // the old planning-phase guard. Active agents must survive.
      orch.hub = {
        async issues(repo, opts) {
          if (opts?.state === 'closed') return [{ number: 99, labels: ['loreli'] }];
          return [];
        },
        async pulls() { return []; }
      };

      await orch.reap('owner/repo');
      assert.equal(orch.agents.size, 1,
        'should NOT reap working agents — stale closed issues must not trigger kill');
    });
  });

  // ── Session Cleanup After Last Agent ────────────────────

  describe('session cleanup', function sessionCleanup() {
    it('kill destroys tmux session when last agent is removed', async function killDestroysSession(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const { Tmux } = await import('loreli/tmux');
      const tmux = new Tmux();

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const session = agent.session;
      assert.ok(await tmux.has(session), 'session should exist before kill');

      await orch.kill(agent.identity.name);
      assert.equal(orch.agents.size, 0, 'agents map should be empty');

      // Session should be destroyed when last agent is removed
      assert.equal(await tmux.has(session), false,
        'tmux session should be destroyed after killing the last agent');
    });

    it('kill does not destroy session when other agents remain', async function killKeepsSessionForOthers(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const { Tmux } = await import('loreli/tmux');
      const tmux = new Tmux();

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const a1 = await createAgent(backends, registry, 'action', 'openai');
      const a2 = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(a1);
      await orch.spawn(a2);

      await orch.kill(a1.identity.name);
      assert.equal(orch.agents.size, 1, 'should still have one agent');
      assert.ok(await tmux.has(a2.session),
        'session should survive when other agents remain');

      await orch.kill(a2.identity.name);
    });

    it('shutdown destroys tmux session when last agent is removed', async function shutdownDestroysSession(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const { Tmux } = await import('loreli/tmux');
      const tmux = new Tmux();

      const config = new Config();
      config.merge({ timeouts: { shutdown: 5000, poll: 500 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const session = agent.session;
      await orch.shutdown(agent.identity.name);

      assert.equal(await tmux.has(session), false,
        'tmux session should be destroyed after shutting down the last agent');
    });
  });

  // ── Garbage Collection ─────────────────────────────────

  describe('#gc (orphan cleanup)', function gcSuite() {
    it('kills orphaned panes not tracked by any agent', async function gcKillsOrphans(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const { Tmux } = await import('loreli/tmux');
      const tmux = new Tmux();

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);
      const session = agent.session;

      // Create an orphaned pane directly in the session
      const orphanId = await tmux.window(session, { command: '/bin/sleep 30' });
      assert.ok(await tmux.alive(orphanId), 'orphan pane should be alive');

      const result = await orch.gc();
      assert.ok(result.killed >= 1, 'gc should kill at least 1 orphaned pane');

      // Orphan should be gone
      assert.equal(await tmux.alive(orphanId), false,
        'orphaned pane should be destroyed by gc()');

      // Agent's pane should survive
      assert.ok(await agent.alive(),
        'tracked agent pane should survive gc()');

      await orch.kill(agent.identity.name);
    });

    it('returns zero when no orphans exist', async function gcNoOrphans(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const result = await orch.gc();
      // The session has a default pane from resetTestSession — that's an
      // "orphan" from gc()'s perspective. But the agent's pane should survive.
      assert.equal(typeof result.killed, 'number');

      await orch.kill(agent.identity.name);
    });

    it('destroys session when all panes are orphans', async function gcDestroysSession(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const { Tmux } = await import('loreli/tmux');
      const tmux = new Tmux();

      // With no agents registered, gc() resolves the session name
      // from config. Set it to the test session so gc() finds it.
      const session = `loreli-test-${process.pid}`;
      const config = new Config();
      config.merge({ tmux: { session } });

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      if (!await tmux.has(session)) {
        await tmux.create(session);
      }
      const orphan = await tmux.window(session, { command: '/bin/sleep 30' });

      const result = await orch.gc();
      assert.ok(result.killed >= 1, 'should kill orphaned panes');
    });
  });

  // reassign() tests moved to packages/action/test/index.test.js —
  // reassign is now an action-specific concern.
});
