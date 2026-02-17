/**
 * ReviewWorkflow tests — scan, forward, land, gate, signoff.
 *
 * Uses real BackendRegistry.discover() and creates real agent instances.
 * Tests needing GitHub or backends skip when not available.
 *
 * IMPORTANT: Sequential execution required — see orchestrator test header.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ReviewWorkflow } from '../src/index.js';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import {
  createHub, createAgent, skipWithoutBackends,
  resetTestSession, killTestSession, skipWithoutToken, TEST_REPO
} from 'loreli/test-utils';

describe('ReviewWorkflow', { concurrency: 1 }, function reviewSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;

  after(async function suiteTeardown() {
    await killTestSession();
  });

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-review-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  // ── Workflow Contract ─────────────────────────────────

  describe('Workflow contract', function contractSuite() {
    it('has static role set to reviewer', function hasRole() {
      assert.equal(ReviewWorkflow.role, 'reviewer');
    });

    it('has static template pointing to reviewer.md', function hasTemplate() {
      assert.ok(ReviewWorkflow.template.endsWith('reviewer.md'));
    });

    it('agents() filters to reviewer agents only', async function filtersAgents(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, null);
      const reviewers = workflow.agents();
      assert.equal(reviewers.length, 1);
      assert.equal(reviewers[0].role, 'reviewer');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('reactor returns scan, forward, land handlers', function reactorHandlers() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new ReviewWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.scan, 'should have scan handler');
      assert.ok(handlers.forward, 'should have forward handler');
      assert.ok(handlers.land, 'should have land handler');
    });
  });

  // ── Scan ────────────────────────────────────────────────

  describe('#scan', function scanSuite() {
    it('dispatches reviewer for new PRs', async function scanDispatches(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: 'Closes #1' }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].pr, 42);
      assert.equal(dispatched[0].reviewer, reviewer.identity.name);
      assert.ok(workflow._watched.has(42), 'PR should be tracked');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('skips already-tracked PRs', async function scanSkipsTracked(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test', body: '' }],
        files: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.scan('owner/repo');
      assert.ok(workflow._watched.has(42));

      const second = await workflow.scan('owner/repo');
      assert.equal(second.length, 0, 'should not dispatch again for tracked PR');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('matches PRs to dormant action agents (oneshot relay cleanup)', async function scanMatchesDormant(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');

      const hub = {
        pulls: async () => [{ number: 55, head: `${action.identity.name}/work`, base: 'main', title: 'Relay PR', body: 'Auto-created' }],
        files: async () => [{ filename: 'solution.js', status: 'added', additions: 5, deletions: 0 }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);

      // Simulate oneshot relay cleanup: agent stops (dormant) but stays
      // registered in the orchestrator so scan() can still match PRs.
      await action.stop();

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 1,
        'scan should match PR to dormant action agent for reviewer dispatch');
      assert.equal(dispatched[0].pr, 55);

      for (const name of [...orch.agents.keys()]) {
        orch.agents.delete(name);
      }
    });

    it('untracks PR when its reviewer is removed from the orchestrator', async function scanUntracksDeadReviewer(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: 'Closes #1' }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);

      // Step 1: scan() tracks the PR with the reviewer
      await workflow.scan('owner/repo');
      assert.ok(workflow._watched.has(42), 'PR should be tracked after initial scan');
      assert.equal(workflow._watched.get(42).reviewer, reviewer.identity.name);

      // Step 2: Simulate stall detection killing the reviewer
      await orch.kill(reviewer.identity.name);
      assert.ok(!orch.agents.has(reviewer.identity.name),
        'reviewer should be removed from orchestrator');

      // Step 3: Enlist a replacement reviewer (for scan to use)
      const replacement = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(replacement);

      // Step 4: scan() must detect the dead reviewer, untrack the PR,
      // and re-dispatch with the replacement reviewer.
      // BUG 22: Without the fix, scan() skips PR #42 because it's still
      // in _watched, creating a deadlock — no review progress possible.
      const dispatched = await workflow.scan('owner/repo');
      assert.equal(dispatched.length, 1,
        'scan() must re-dispatch PR when its reviewer is gone from orchestrator');
      assert.equal(dispatched[0].reviewer, replacement.identity.name,
        'replacement reviewer should be assigned');

      await orch.kill(action.identity.name);
      await orch.kill(replacement.identity.name);
    });

    it('evicts tracked PR when reviewer is stalled beyond stall timeout', async function scanEvictsStalled(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        pulls: async () => [{ number: 77, head: `${action.identity.name}/issue-5`, base: 'main', title: 'Test PR', body: 'Closes #5' }],
        files: async () => [{ filename: 'app.js', status: 'modified', additions: 3, deletions: 1 }]
      };

      const config = new Config();
      config.merge({ timeouts: { stall: 200 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);

      // Step 1: scan() tracks the PR with the reviewer
      await workflow.scan('owner/repo');
      assert.ok(workflow._watched.has(77), 'PR should be tracked');

      // Step 2: Simulate reviewer being idle for > 1x stall timeout.
      // The reviewer is still alive in the orchestrator — it hasn't been
      // killed yet — but it's idle long enough that waiting for tier 3
      // would exceed the review timeout.
      orch._lastActivity.set(
        reviewer.identity.name,
        new Date(Date.now() - 500).toISOString()
      );

      // Step 3: scan() must evict the stalled reviewer's tracked PR
      // so it can be re-assigned to a fresh reviewer.
      const dispatched = await workflow.scan('owner/repo');
      assert.equal(dispatched.length, 1,
        'scan() must re-dispatch PR when reviewer is stalled beyond stall timeout');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('preserves round count across reviewer evictions', async function scanPreservesRounds(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        pulls: async () => [{ number: 33, head: `${action.identity.name}/issue-8`, base: 'main', title: 'Test', body: '' }],
        files: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);

      // Step 1: scan() adds the PR with rounds: 0
      await workflow.scan('owner/repo');
      assert.equal(workflow._watched.get(33).rounds, 0);

      // Step 2: Simulate 3 rounds of review
      workflow._watched.get(33).rounds = 3;

      // Step 3: Kill reviewer → eviction on next scan
      await orch.kill(reviewer.identity.name);

      const replacement = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(replacement);

      // Step 4: scan() should restore the round count from _evictedRounds
      await workflow.scan('owner/repo');
      assert.equal(workflow._watched.get(33).rounds, 3,
        'round count must be preserved across evictions — without this, escalation never triggers');

      await orch.kill(action.identity.name);
      await orch.kill(replacement.identity.name);
    });
  });

  // ── Forward ─────────────────────────────────────────────

  describe('#forward', function forwardSuite() {
    it('relays REQUEST_CHANGES feedback to action agent', async function forwardRelays(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix the tests', submitted: new Date().toISOString() }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[55, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      const forwarded = await workflow.forward('owner/repo');
      assert.equal(forwarded.length, 1);
      assert.equal(forwarded[0].pr, 55);
      assert.equal(forwarded[0].action, action.identity.name);
      assert.equal(workflow._watched.get(55).rounds, 1);

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('respawns dormant action agent before relaying feedback', async function forwardRespawns(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix the bug', submitted: new Date().toISOString() }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      // Simulate what relay() does: stop the action agent → dormant
      await action.stop();
      assert.equal(action.state, 'dormant', 'action agent should be dormant after stop');

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[77, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      // forward() must respawn the dormant agent before sending feedback.
      const forwarded = await workflow.forward('owner/repo');
      assert.equal(forwarded.length, 1, 'should forward feedback to respawned action agent');
      assert.equal(action.state, 'working',
        'agent should be working after forward — spawn() followed by send() transitions to working');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('skips already-relayed review on subsequent ticks', async function forwardDedup(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      // Return the same review every time — simulates the state between
      // forwarding and the action agent addressing the feedback.
      const review = { id: 1, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix this', submitted: new Date().toISOString() };
      const hub = { reviews: async () => [review] };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[88, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      // First forward should relay the review
      const first = await workflow.forward('owner/repo');
      assert.equal(first.length, 1, 'first tick should relay feedback');

      // Second forward with the SAME review must be skipped — the agent
      // is already working on it. Re-sending kills one-shot panes.
      const second = await workflow.forward('owner/repo');
      assert.equal(second.length, 0,
        'second tick must skip — same review already relayed');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('starts relay watcher for one-shot agents after forwarding feedback', async function forwardRelay(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai', { backend: 'codex' });
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      let relayStarted = false;
      const review = { id: 1, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix this', submitted: new Date().toISOString() };
      const hub = { reviews: async () => [review] };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      // Spy on _relayForward to verify it is called for one-shot agents
      const orig = workflow._relayForward?.bind(workflow);
      workflow._relayForward = function spyRelay(...args) {
        relayStarted = true;
        // Don't actually run the relay — just verify it was called
      };

      const forwarded = await workflow.forward('owner/repo');
      assert.equal(forwarded.length, 1, 'should forward feedback');

      // One-shot agents must trigger the relay watcher so their changes
      // get committed and the reviewer is re-dispatched.
      assert.ok(action.oneshot,
        'test requires a one-shot agent backend (codex)');
      assert.ok(relayStarted,
        '_relayForward must be called for one-shot agents after forwarding feedback');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });
  });

  // ── Land ────────────────────────────────────────────────

  describe('#land', function landSuite() {
    it('detects approval and merges', async function landMerges(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let merged = false;
      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const comments = [];
      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => { merged = true; },
        issues: async () => [],
        as(identity, role) {
          return {
            async comment(repo, number, body) {
              comments.push({ repo, number, body, identity: identity.name, role });
            }
          };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');
      assert.equal(landed.length, 1);
      assert.equal(landed[0].pr, 99);
      assert.equal(landed[0].merged, true);
      assert.ok(merged, 'hub.merge should have been called');

      // land() kills both reviewer and action (all PRs finalized)
      // so cleanup is a no-op — verify they're gone
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should already be killed by land()');
      assert.ok(!orch.agents.has(reviewer.identity.name),
        'reviewer should already be killed by land()');
    });

    it('kills the reviewer immediately when PR is merged', async function landKillsReviewer(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {},
        issues: async () => [],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      // Reviewer is working — interactive process still alive after
      // posting its approval. land() must kill it immediately after
      // the PR is merged, not wait for the reap sweep.
      reviewer.transition('working');

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      await workflow.land('owner/repo');

      // Reviewer should be gone — killed immediately by land()
      assert.ok(!orch.agents.has(reviewer.identity.name),
        'reviewer must be killed immediately when PR is merged — not left for stall detection');

      // Action also killed by land() — all PRs finalized
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should already be killed by land()');
    });

    it('posts signoff comment before merge for audit trail', async function landPostsSignoff(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let merged = false;
      const timeline = [];
      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      // Hub tracks the order of operations: signoff comment before merge
      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => { timeline.push('merge'); merged = true; },
        issues: async () => [],
        as(identity, role) {
          return {
            async comment(repo, number, body) {
              timeline.push(`comment:${body}`);
            }
          };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');
      assert.equal(landed.length, 1);
      assert.ok(merged, 'should merge');

      // Signoff comment must appear BEFORE merge in the timeline.
      // Match on the machine-readable marker (loreli:signoff) rather
      // than visible themed text, since approval messages are random.
      const signoffIdx = timeline.findIndex(function isSignoff(e) { return e.startsWith('comment:') && e.includes('loreli:signoff'); });
      const mergeIdx = timeline.indexOf('merge');
      assert.ok(signoffIdx >= 0, 'signoff comment should be posted');
      assert.ok(mergeIdx >= 0, 'merge should happen');
      assert.ok(signoffIdx < mergeIdx, 'signoff comment must come before merge');

      // land() kills both reviewer and action — all PRs finalized
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should already be killed by land()');
    });
    it('removes PR from _watched when merge fails with 405', async function landMergeFail(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {
          const err = new Error('405 - Method Not Allowed');
          err.status = 405;
          throw err;
        },
        issues: async () => [],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[88, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');

      // Merge failed, but land() must not leave the PR in _watched
      // or it will retry on every tick, creating an infinite loop.
      assert.ok(!workflow._watched.has(88),
        'PR must be removed from _watched after merge failure to prevent infinite retry');
      assert.equal(landed.length, 1, 'should return a landed entry');
      assert.equal(landed[0].merged, false, 'merged should be false on failure');

      // land() kills both reviewer and action — all PRs finalized
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should already be killed by land()');
    });

    it('kills action agent when last PR merges', async function landKillsAction(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {},
        issues: async () => [],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      await workflow.land('owner/repo');

      // After merging the last PR, action agent should be killed
      // unconditionally — reactor handles re-enlistment for new work
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should be killed when all PRs finalize');
    });

    it('kills action agents unconditionally when all PRs finalize', async function landKillsActionAlways(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {},
        // Open loreli issues still exist — but land() must kill action
        // agents regardless. GitHub auto-close is async; relying on
        // issue state here causes zombie agents. The reactor re-enlists
        // fresh agents when new work appears.
        issues: async () => [{ number: 5, labels: [{ name: 'loreli' }] }],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      await workflow.land('owner/repo');

      // Action agent killed even with open issues — reactor re-enlists
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent must be killed when all PRs finalize — reactor handles re-enlistment');
    });

    it('scan does not re-add PRs that failed to merge', async function scanSkipsCompleted(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      // Hub: PR is still open, approved, but merge fails with 405
      const hub = {
        pulls: async () => [{ number: 55, head: `${action.identity.name}/work`, base: 'main', title: 'test', body: '' }],
        files: async () => [],
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {
          const err = new Error('405 - Pull Request is not mergeable');
          err.status = 405;
          throw err;
        },
        issues: async () => [],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);

      // Step 1: scan() finds the PR and dispatches reviewer
      await workflow.scan('owner/repo');
      assert.ok(workflow._watched.has(55), 'PR should be tracked after scan');

      // Step 2: land() tries merge, fails, removes from _watched
      const landed = await workflow.land('owner/repo');
      assert.ok(!workflow._watched.has(55), 'PR should be removed from _watched after merge failure');

      // Step 3: scan() runs again — must NOT re-add the failed PR
      await workflow.scan('owner/repo');
      assert.ok(!workflow._watched.has(55),
        'scan() must not re-add a PR that previously failed to merge');

      // land() kills both reviewer and action — all PRs finalized
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should already be killed by land()');
    });
  });

  // ── Escalation ──────────────────────────────────────────

  describe('#_escalate', function escalateSuite() {
    it('escalates exactly at maxRounds, not one round after', async function escalatesAtMaxRounds(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      let approvedVia = null;
      const review = { id: 50, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Needs work', submitted: new Date().toISOString() };
      const hub = {
        reviews: async () => [review],
        label: async () => {},
        unlabel: async () => {},
        as() {
          return {
            async review(repo, number, opts) { approvedVia = opts.event; },
            async discuss() {},
            async comment() {}
          };
        }
      };

      // maxRounds=3 means round 3 is the last allowed round —
      // escalation must trigger ON round 3, not wait until round 4.
      const config = new Config();
      config.merge({ watch: { maxRounds: 3 }, reviewers: [] });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      // Simulate 2 rounds already completed — next forward() is round 3
      workflow._watched = new Map([[66, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 2 }]]);

      await workflow.forward('owner/repo');

      // After round 3 (the max), escalation must have triggered.
      // With `>` instead of `>=`, this assertion fails — round 3
      // plays normally and escalation is deferred to round 4.
      assert.equal(approvedVia, 'APPROVE',
        'escalation must trigger at maxRounds (round 3), not one round later');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('auto-approve uses hub.as() scoping for review calls', async function escalateScopesHub(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      let scopedReviewCalled = false;
      const review = { id: 88, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Needs changes', submitted: new Date().toISOString() };

      // Hub that requires scoping — direct review() throws, matching
      // production behavior where GitHubHub enforces as() first.
      const hub = {
        reviews: async () => [review],
        review() { throw new Error('hub.review() requires scoping — call hub.as(identity, role) first'); },
        label: async () => {},
        unlabel: async () => {},
        as() {
          return {
            async review(repo, number, opts) { scopedReviewCalled = true; },
            async discuss() {},
            async comment() {}
          };
        }
      };

      const config = new Config();
      config.merge({ watch: { maxRounds: 2 }, reviewers: [] });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[88, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 2 }]]);

      await workflow.forward('owner/repo');

      assert.ok(scopedReviewCalled,
        '_escalate must call hub.as(identity, role).review() — not hub.review() directly');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('auto-approves PR when maxRounds exceeded and no human reviewers configured', async function forwardEscalates(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      let approvedVia = null;
      const labeled = [];
      let unlabeled = null;
      const review = { id: 99, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix this', submitted: new Date().toISOString() };
      const hub = {
        reviews: async () => approvedVia ? [{ id: 100, state: 'APPROVED', author: 'loreli', submitted: new Date().toISOString() }] : [review],
        label: async (repo, number, names) => { labeled.push(...names); },
        unlabel: async (repo, number, name) => { unlabeled = name; },
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        as() {
          return {
            async review(repo, number, opts) { approvedVia = opts.event; },
            async discuss() {},
            async comment() {}
          };
        }
      };

      // Config with maxRounds=2 and NO human reviewers
      const config = new Config();
      config.merge({ watch: { maxRounds: 2 }, reviewers: [] });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      // Set rounds to 2 (already at max) — next forward() should escalate
      workflow._watched = new Map([[77, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 2 }]]);

      const forwarded = await workflow.forward('owner/repo');

      // Escalation without human reviewers must auto-approve so land()
      // can merge. Without this, the PR is orphaned and the review
      // cycle never converges.
      assert.equal(approvedVia, 'APPROVE',
        '_escalate must auto-approve when no human reviewers are configured');

      // Verify label application — escalation must apply loreli:approved
      // alongside loreli:needs-attention.
      assert.ok(labeled.includes('loreli:approved'),
        `escalate must apply loreli:approved, got: ${labeled.join(', ')}`);
      assert.ok(labeled.includes('loreli:needs-attention'),
        `escalate must apply loreli:needs-attention, got: ${labeled.join(', ')}`);
      assert.equal(unlabeled, 'loreli:changes-requested',
        'escalate must remove loreli:changes-requested');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });
  });

  // ── Gate ────────────────────────────────────────────────

  describe('#gate', function gateSuite() {
    it('throws when no reviewers configured', async function gateNoReviewers(t) {
      if (skipWithoutToken(t)) return;

      const hub = createHub();
      const config = new Config();
      config.merge({ reviewers: [] });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await assert.rejects(() => workflow.gate(TEST_REPO, 1), { message: /No reviewers/ });
    });

    it('requests review and kills agents', async function gateRequestsReview(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const config = new Config();
      config.merge({ reviewers: ['akazemier-godaddy'] });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const workflow = new ReviewWorkflow(orch, hub);

      try {
        const result = await workflow.gate(TEST_REPO, 1);
        assert.ok(result.reviewers);
        assert.ok(result.gatedAt);
        assert.equal(orch.agents.size, 0, 'agents should be killed after gate');
      } catch (err) {
        assert.ok(
          err.message.includes('review') || err.message.includes('Not Found') ||
          err.message.includes('client identity'),
          `Unexpected gate error: ${err.message}`
        );
      }
    });
  });

  // ── Render ────────────────────────────────────────────

  describe('#render', function renderSuite() {
    it('renders reviewer template with variables', async function renders() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new ReviewWorkflow(orch, null);
      const result = await workflow.render({
        name: 'megatron-0',
        repo: 'owner/repo',
        faction: 'decepticon',
        provider: 'anthropic'
      });

      assert.ok(result.includes('megatron-0'));
      assert.ok(result.includes('review agent'));
    });
  });
});
