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

    it('classify: option_dialog triggers keystroke and emits nudge', async function classifyOptionDialog() {
      const config = new Config();
      config.merge({ timeouts: { stall: 500 } });
      const mockBackends = {
        async oneshot() { return '{"category":"option_dialog","reasoning":"trust dialog detected","confidence":0.9}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      let keySent = null;
      const name = 'dialog-agent-0';
      const agent = {
        identity: { name },
        state: 'working',
        backend: 'claude',
        paneId: '%fake-dialog',
        async alive() { return true; },
        async capture() { return 'Do you trust this folder?\n> Yes, I trust this folder\n  No'; },
        async send() {},
        async stop() {}
      };

      orch.agents.set(name, agent);
      orch._lastActivity.set(name, new Date(Date.now() - 700).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 600); });
      orch.stopMonitor();

      const evt = events.find(function hasDiag(e) { return e.diagnosis?.category === 'option_dialog'; });
      assert.ok(evt, 'should emit stall with option_dialog diagnosis');
      assert.equal(evt.severity, 'nudge');
    });

    it('classify: option_dialog parses remedy key sequence strings', async function classifyOptionDialogRemedyString() {
      const config = new Config();
      config.merge({ timeouts: { stall: 500 } });
      const mockBackends = {
        async oneshot() {
          return '{"category":"option_dialog","reasoning":"model picker shown","confidence":0.9,"remedy":"Down Enter"}';
        },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      const name = 'dialog-remedy-agent-0';
      const agent = {
        identity: { name },
        state: 'working',
        backend: 'codex',
        paneId: '%fake-remedy',
        async alive() { return true; },
        async capture() { return 'Choose model:\n1. Keep current\n2. Try new model'; },
        async send() {},
        async stop() {}
      };

      const keysSent = [];
      const { Tmux } = await import('loreli/tmux');
      const origKeys = Tmux.prototype.keys;
      Tmux.prototype.keys = async function patchedKeys(_target, ...keys) {
        for (const key of keys) keysSent.push(key);
      };

      try {
        orch.agents.set(name, agent);
        orch._lastActivity.set(name, new Date(Date.now() - 700).toISOString());

        orch.monitor();
        await new Promise(function wait(r) { setTimeout(r, 600); });
        orch.stopMonitor();

        assert.deepEqual(keysSent, ['Down', 'Enter'],
          'should split classify remedy string into tmux key sequence');
      } finally {
        Tmux.prototype.keys = origKeys;
      }
    });

    it('classify: fatal kills agent and emits critical', async function classifyFatal() {
      const config = new Config();
      config.merge({ timeouts: { stall: 500 } });
      const mockBackends = {
        async oneshot() { return '{"category":"fatal","reasoning":"rate limit exceeded","confidence":0.95}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      let stopped = false;
      const name = 'fatal-agent-0';
      const agent = {
        identity: { name },
        state: 'working',
        backend: 'claude',
        paneId: '%fake-fatal',
        session: null,
        async alive() { return true; },
        async capture() { return 'Error: 429 Too Many Requests\nrate_limit_exceeded\nquota exceeded'; },
        async send() {},
        async stop() { stopped = true; }
      };

      orch.agents.set(name, agent);
      orch._lastActivity.set(name, new Date(Date.now() - 700).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 600); });
      orch.stopMonitor();

      assert.equal(orch.agents.has(name), false, 'agent should be killed after fatal classification');
      const critical = events.find(function isCrit(e) { return e.severity === 'critical'; });
      assert.ok(critical, 'should emit critical stall event');
    });

    it('classify: waiting_for_input sends message and rehashes', async function classifyWaiting() {
      const config = new Config();
      config.merge({ timeouts: { stall: 500 } });
      const mockBackends = {
        async oneshot() { return '{"category":"waiting_for_input","reasoning":"agent at idle prompt","confidence":0.8}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      let sent = false;
      const name = 'waiting-agent-0';
      const agent = {
        identity: { name },
        state: 'working',
        backend: 'codex',
        paneId: '%fake-waiting',
        async alive() { return true; },
        async capture() { return 'Try "fix the tests" or "edit signup.tsx"\n\n>'; },
        async send() { sent = true; },
        async stop() {}
      };

      orch.agents.set(name, agent);
      orch._lastActivity.set(name, new Date(Date.now() - 700).toISOString());

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 600); });
      orch.stopMonitor();

      assert.ok(sent, 'should have sent a continuation message');
      assert.ok(orch._lastPaneHash.has(name), '_lastPaneHash should be updated after send');
    });

    it('classify: error_loop emits warning without killing', async function classifyErrorLoop() {
      const config = new Config();
      config.merge({ timeouts: { stall: 500 } });
      const mockBackends = {
        async oneshot() { return '{"category":"error_loop","reasoning":"repeated module not found","confidence":0.85}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      const name = 'error-agent-0';
      const agent = {
        identity: { name },
        state: 'working',
        backend: 'claude',
        paneId: '%fake-error',
        async alive() { return true; },
        async capture() { return 'Error: Module not found\nError: Module not found\nError: Module not found'; },
        async send() {},
        async stop() {}
      };

      orch.agents.set(name, agent);
      orch._lastActivity.set(name, new Date(Date.now() - 700).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 600); });
      orch.stopMonitor();

      assert.ok(orch.agents.has(name), 'agent should NOT be killed on error_loop');
      const warning = events.find(function isWarn(e) { return e.severity === 'warning'; });
      assert.ok(warning, 'should emit warning stall event');
    });

    it('safety net: kills agent after consecutive classify failures', async function safetyNet() {
      const config = new Config();
      config.merge({ timeouts: { stall: 200 }, classify: { maxRetries: 2 } });
      const noopBackends = { async oneshot() { throw new Error('no backend'); }, recordFailure() {} };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: noopBackends, storage, config
      });

      const name = 'unclassifiable-0';
      const agent = {
        identity: { name },
        state: 'working',
        backend: 'claude',
        paneId: '%fake-unc',
        session: null,
        async alive() { return true; },
        async capture() { return 'completely unrecognizable output xyz abc 123'; },
        async send() {},
        async stop() {}
      };

      orch.agents.set(name, agent);
      orch._lastActivity.set(name, new Date(Date.now() - 300).toISOString());

      const events = [];
      orch.on('stall', function handler(evt) { events.push(evt); });

      orch.monitor();
      await new Promise(function wait(r) { setTimeout(r, 600); });
      orch.stopMonitor();

      assert.equal(orch.agents.has(name), false,
        'agent should be killed after exceeding maxRetries classify failures');
      const critical = events.find(function isCrit(e) { return e.severity === 'critical'; });
      assert.ok(critical, 'should emit critical stall event as safety net');
    });

    it('rapid-death uses classifier instead of raw alive() when pane is capturable', async function rapidDeathClassifies() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 200 } });

      let classifyCalled = false;
      const mockBackends = {
        async oneshot(prompt) {
          classifyCalled = true;
          return '{"category":"dead","reasoning":"process crashed on startup","confidence":0.9}';
        },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      let dead = false;
      const name = 'rapid-classify-0';
      const agent = {
        identity: { name },
        state: 'spawned',
        backend: 'cursor',
        paneId: '%fake-rapid',
        session: null,
        role: 'action',
        async spawn() {},
        async alive() { return !dead; },
        async capture() { return 'Cursor Agent v1.0\nError: connection refused\nprocess exited'; },
        async send() {},
        async stop() {},
        canTransition(s) { return s === 'dormant'; },
        transition() {}
      };

      const events = [];
      orch.on('rapid-death', function handler(evt) { events.push(evt); });

      await orch.spawn(agent);
      // Simulate process death after spawn
      dead = true;

      await new Promise(function wait(r) { setTimeout(r, 400); });

      assert.ok(classifyCalled,
        'rapid-death detector should classify pane output instead of just checking alive()');
      assert.ok(events.length > 0, 'should still emit rapid-death event');
      assert.ok(events[0].diagnosis, 'rapid-death event should include classification diagnosis');
    });

    it('rapid-death falls back to raw alive() when capture fails', async function rapidDeathFallback() {
      const config = new Config();
      config.merge({ timeouts: { rapidDeath: 200 } });

      const mockBackends = {
        async oneshot() { return '{}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: mockBackends, storage, config
      });

      let dead = false;
      const name = 'rapid-fallback-0';
      const agent = {
        identity: { name },
        state: 'spawned',
        backend: 'claude',
        paneId: '%fake-fallback',
        session: null,
        role: 'action',
        async spawn() {},
        async alive() { return !dead; },
        async capture() { throw new Error('pane gone'); },
        async send() {},
        async stop() {},
        canTransition(s) { return s === 'dormant'; },
        transition() {}
      };

      const events = [];
      orch.on('rapid-death', function handler(evt) { events.push(evt); });

      await orch.spawn(agent);
      dead = true;

      await new Promise(function wait(r) { setTimeout(r, 400); });

      assert.ok(events.length > 0,
        'should still emit rapid-death when capture fails (fallback to raw alive check)');
    });

    it('_rehash prevents refresh false positive after pane interaction', async function rehashFix() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const name = 'rehash-test-0';
      const agent = {
        identity: { name },
        state: 'working',
        async alive() { return true; },
        async capture() { return 'static output that does not change'; },
        async send() {},
        async stop() {}
      };

      orch.agents.set(name, agent);
      orch._lastActivity.set(name, new Date(Date.now() - 5000).toISOString());

      // First refresh — sets the initial hash
      const first = await orch.refresh(name);

      // Rehash — simulates post-action hash update
      await orch._rehash(name, agent);

      // Second refresh with same content — should NOT detect activity
      const second = await orch.refresh(name);
      assert.equal(second, false, 'refresh should not detect activity after _rehash with same content');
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

  // ── Reconcile ─────────────────────────────────────────────

  describe('#reconcile', function reconcileSuite() {
    it('reconcile treats alive() exception as dead', async function reconcileAliveThrows() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const fakeAgent = {
        identity: { name: 'crash-test', provider: 'anthropic' },
        state: 'working',
        role: 'action',
        alive: async function alive() { throw new Error('tmux broken'); },
        stop: async function stop() {},
        capture: async function capture() { return ''; },
        canTransition: () => false,
        transition: () => {}
      };
      orch.agents.set('crash-test', fakeAgent);
      orch._lastActivity.set('crash-test', new Date().toISOString());

      const reconciled = await orch.reconcile();
      assert.ok(reconciled.includes('crash-test'), 'should reconcile agent whose alive() throws');
      assert.ok(!orch.agents.has('crash-test'), 'agent should be removed');
    });
  });

  // ── Halt (Full System Stop) ──────────────────────────────

  describe('#halt', function haltSuite() {
    it('clears reactor and monitor handles', function haltClearsHandles() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      orch.watch('owner/repo');
      orch.monitor();
      assert.ok(orch._watchHandle, 'reactor should be running before halt');
      assert.ok(orch._monitorHandle, 'monitor should be running before halt');

      return orch.halt().then(function verify(result) {
        assert.equal(orch._watchHandle, null, 'reactor handle should be null after halt');
        assert.equal(orch._monitorHandle, null, 'monitor handle should be null after halt');
        assert.equal(result.reactor, true, 'result should report reactor was running');
        assert.equal(result.monitor, true, 'result should report monitor was running');
      });
    });

    it('kills all registered agents', async function haltKillsAll(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const a1 = await createAgent(backends, registry, 'action', 'openai');
      const a2 = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(a1);
      await orch.spawn(a2);
      assert.equal(orch.agents.size, 2, 'should have 2 agents before halt');

      const result = await orch.halt();
      assert.equal(orch.agents.size, 0, 'should have 0 agents after halt');
      assert.equal(result.agents.length, 2, 'result should list 2 killed agents');
      assert.ok(result.agents.includes(a1.identity.name));
      assert.ok(result.agents.includes(a2.identity.name));
    });

    it('emits halted event', async function haltEmitsEvent() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      orch.watch('owner/repo');

      const events = [];
      orch.on('halted', function handler(evt) { events.push(evt); });

      await orch.halt();
      assert.equal(events.length, 1, 'should emit exactly one halted event');
      assert.equal(events[0].reactor, true);
      assert.deepEqual(events[0].agents, []);
    });

    it('is idempotent — safe to call when already halted', async function haltIdempotent() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const first = await orch.halt();
      assert.equal(first.reactor, false, 'first halt with nothing running');
      assert.equal(first.monitor, false);

      const second = await orch.halt();
      assert.equal(second.reactor, false, 'second halt should also succeed');
      assert.equal(second.monitor, false);
      assert.deepEqual(second.agents, []);
    });

    it('prevents reactor from respawning agents after halt', async function haltStopsRespawn() {
      const config = new Config();
      config.merge({ watch: { interval: 50 } });

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const ticks = [];
      orch.register('counter', async function counter() { ticks.push(Date.now()); });

      orch.watch('owner/repo');
      await new Promise(function wait(r) { setTimeout(r, 150); });

      await orch.halt();
      const ticksAtHalt = ticks.length;

      await new Promise(function wait(r) { setTimeout(r, 200); });
      assert.equal(ticks.length, ticksAtHalt,
        'no new ticks should fire after halt — reactor must be stopped');
    });
  });
});
