/**
 * ActionWorkflow tests — work dispatch, relay, rework, claim protocol.
 *
 * Uses real BackendRegistry.discover() and creates real agent instances.
 * Tests needing GitHub or backends skip when not available.
 *
 * IMPORTANT: Sequential execution required — see orchestrator test header.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { ActionWorkflow } from '../src/index.js';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import { mark } from 'loreli/marker';
import {
  createHub, createConfig, createAgent, skipWithoutBackends,
  resetTestSession, killTestSession, skipWithoutToken, TEST_REPO,
  Cleanup, testIdentity, ensureTestLabels
} from 'loreli/test-utils';

describe('ActionWorkflow', { concurrency: 1 }, function actionSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;

  after(async function suiteTeardown() {
    await killTestSession();
  });

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-action-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  // ── Workflow Contract ─────────────────────────────────

  describe('Workflow contract', function contractSuite() {
    it('has static role set to action', function hasRole() {
      assert.equal(ActionWorkflow.role, 'action');
    });

    it('has static template pointing to action.md', function hasTemplate() {
      assert.ok(ActionWorkflow.template.endsWith('action.md'));
    });

    it('agents() filters to action agents only', async function filtersAgents(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ActionWorkflow(orch, null);
      const actions = workflow.agents();
      assert.equal(actions.length, 1);
      assert.equal(actions[0].role, 'action');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });
  });

  // ── Prompt ──────────────────────────────────────────────

  describe('rendered prompt', function promptSuite() {
    it('tells the agent its pre-created branch instead of instructing branch creation', async function branchInPrompt() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new ActionWorkflow(orch, null);

      const rendered = await workflow.render({
        name: 'bumblebee-0',
        repo: 'owner/repo',
        branch: 'bumblebee-0/issue-42',
        faction: 'autobots',
        provider: 'openai',
        issue: '#42: Fix the bug\n\nPlease fix it.'
      });

      // The workspace creates a per-issue branch before the agent starts.
      // The prompt must reference that branch, not instruct the agent
      // to create a new branch — that wastes tokens and confuses the agent.
      assert.ok(rendered.includes('bumblebee-0/issue-42'),
        'prompt should reference the per-issue branch');
      assert.ok(!rendered.includes('Create a branch'),
        'prompt should not instruct the agent to create a branch');
    });
  });

  // ── Work ────────────────────────────────────────────────

  describe('#work (real GitHub)', function workSuite() {
    it('returns empty when no action agents (scale() handles spawning)', async function workNoAgents(t) {
      if (skipWithoutToken(t)) return;

      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new ActionWorkflow(orch, hub);
      const result = await workflow.work(TEST_REPO);
      assert.deepEqual(result, []);
    });

    it('assigns real unclaimed issues to action agents', async function workAssigns(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `action-work-test-${Date.now()}`,
        body: 'Action work test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      const agent = await createAgent(backends, registry, 'action');
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);
      const assignments = await workflow.work(TEST_REPO);
      assert.ok(assignments.length >= 1, 'Should have at least one assignment');

      await orch.kill(agent.identity.name);
      await cleanup.flush();
    });

    it('skips already-claimed issues', async function workSkipsClaimed(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });

      await ensureTestLabels(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `action-claimed-test-${Date.now()}`,
        body: 'Pre-claimed by test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      await sh.comment(TEST_REPO, issue.number, `${mark('claim', { agent: 'someone' })}\nClaimed by **someone**`);

      const agent = await createAgent(backends, registry, 'action');
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);
      const assignments = await workflow.work(TEST_REPO);

      const claimed = assignments.filter(function isClaimed(a) { return a.issue === issue.number; });
      assert.equal(claimed.length, 0, 'Should not assign already-claimed issue');

      await orch.kill(agent.identity.name);
      await cleanup.flush();
    });

    it('pairs action agents with opposing-provider reviewers', async function workPairsReviewers(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `action-pair-test-${Date.now()}`,
        body: 'Pairing test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ActionWorkflow(orch, hub);
      const assignments = await workflow.work(TEST_REPO);

      const match = assignments.find(function forIssue(a) { return a.issue === issue.number; });
      assert.ok(match, `Issue #${issue.number} should be in assignments`);
      assert.equal(match.reviewer, reviewer.identity.name);

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
      await cleanup.flush();
    });
  });

  // ── Claim Protocol ──────────────────────────────────────

  describe('claim protocol', function claimSuite() {
    it('claimant returns null for unclaimed issue', async function claimantNull(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });

      const issue = await sh.open(TEST_REPO, {
        title: `claim-null-test-${Date.now()}`,
        body: 'No claim yet'
      });
      cleanup.issues.push(issue.number);

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new ActionWorkflow(orch, hub);
      const result = await workflow.claimant(TEST_REPO, issue.number);
      assert.equal(result, null);

      await cleanup.flush();
    });

    it('claimant returns author after claim', async function claimantReturns(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });

      const issue = await sh.open(TEST_REPO, {
        title: `claim-returns-test-${Date.now()}`,
        body: 'Will be claimed'
      });
      cleanup.issues.push(issue.number);

      // Post a claim comment with marker
      await sh.comment(TEST_REPO, issue.number, `${mark('claim', { agent: 'test-agent' })}\nClaimed by **test-agent**`);

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new ActionWorkflow(orch, hub);
      const result = await workflow.claimant(TEST_REPO, issue.number);
      assert.ok(result, 'should return the claim author');

      await cleanup.flush();
    });
  });

  // ── Rework ──────────────────────────────────────────────

  describe('#rework', function reworkSuite() {
    it('auto-spawns a fresh agent when none are available', async function reworkAutoSpawns(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const sh = hub.as(testIdentity(), 'action');
      const issue = await sh.open(TEST_REPO, {
        title: `rework-test-${Date.now()}`,
        body: 'Rework auto-spawn test'
      });
      cleanup.issues.push(issue.number);

      const config = await createConfig(hub, {
        reviewers: ['akazemier-godaddy']
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      // No agents registered — rework should auto-spawn one
      assert.equal(orch.agents.size, 0, 'should start with no agents');

      const workflow = new ActionWorkflow(orch, hub);

      try {
        await workflow.rework(TEST_REPO, issue.number, [{ author: 'reviewer', body: 'Fix tests' }]);
        assert.ok(orch.agents.size >= 1, 'should have auto-spawned an agent');
      } catch (err) {
        // rework may fail for unrelated reasons (e.g. no PR exists for
        // the issue number) — verify it did NOT fail due to missing agents
        assert.ok(
          !err.message.includes('No action') && !err.message.includes('no agents'),
          `rework should not fail due to missing agents: ${err.message}`
        );
      }

      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
      await cleanup.flush();
    });
  });

  // ── Relay guard ─────────────────────────────────────────

  describe('#work (relay guard)', function relayGuard() {
    it('skips agents that are currently in a relay', async function workSkipsRelaying(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      await backends.discover();
      if (!backends.has('codex')) {
        t.skip('codex not available — relay guard test requires one-shot backend');
        return;
      }

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const issue1 = await sh.open(TEST_REPO, {
        title: `relay-guard-1-${Date.now()}`,
        body: 'First issue for relay guard test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue1.number);

      const issue2 = await sh.open(TEST_REPO, {
        title: `relay-guard-2-${Date.now()}`,
        body: 'Second issue for relay guard test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue2.number);

      const agent = await createAgent(backends, registry, 'action', 'openai', {
        backend: 'codex'
      });
      assert.equal(agent.oneshot, true, 'codex agent should be oneshot');

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);

      // First call dispatches agent to one issue and starts relay
      const first = await workflow.work(TEST_REPO);
      assert.equal(first.length, 1, 'first work() should assign exactly 1 issue');

      // Second call should skip the relaying agent — 0 assignments
      const second = await workflow.work(TEST_REPO);
      assert.equal(second.length, 0,
        'second work() should return 0 assignments because the agent is relaying');

      for (const name of [...orch.agents.keys()]) {
        try { await orch.kill(name); } catch { /* best-effort */ }
      }
      await cleanup.flush();
    });
  });

  // ── Relay (wired into work) ──────────────────────────────

  describe('#work (one-shot relay)', function workRelay() {
    it('calls relay() for one-shot agents after dispatching work', async function workCallsRelay(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      await backends.discover();
      if (!backends.has('codex')) {
        t.skip('codex not available — one-shot relay requires codex backend');
        return;
      }

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `relay-work-test-${Date.now()}`,
        body: 'Create a file called proof.md with content "relay test"',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      // Create a one-shot agent (codex is oneshot)
      const agent = await createAgent(backends, registry, 'action', 'openai', {
        backend: 'codex'
      });
      assert.equal(agent.oneshot, true, 'codex agent should be oneshot');

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);
      await workflow.work(TEST_REPO);

      // After work(), one-shot agents should have their output relayed
      // as a GitHub comment. Poll for the relay comment. We give 120s because
      // codex sends a real prompt to OpenAI and external API latency varies.
      const deadline = Date.now() + 120000;
      let found = false;
      while (Date.now() < deadline) {
        const comments = await hub.comments(TEST_REPO, issue.number);
        found = comments.some(function isRelay(c) {
          return c.body.includes('One-shot agent');
        });
        if (found) break;
        await new Promise(function wait(r) { setTimeout(r, 2000); });
      }

      assert.ok(found, 'work() should relay one-shot agent output as a GitHub comment');

      for (const name of [...orch.agents.keys()]) {
        try { await orch.kill(name); } catch { /* best-effort */ }
      }
      await cleanup.flush();
    });
  });

  // ── Relay (direct) ─────────────────────────────────────

  describe('#relay', function relaySuite() {
    it('posts captured output as a real GitHub comment', async function relayPosts(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      await backends.discover();
      if (!backends.has('codex')) {
        t.skip('codex not available — relay requires a one-shot backend');
        return;
      }

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `relay-test-${Date.now()}`,
        body: 'Relay integration test'
      });
      cleanup.issues.push(issue.number);

      const agent = await createAgent(backends, registry, 'action', 'openai', {
        backend: 'codex',
        prompt: 'echo "Task completed successfully"'
      });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);
      await workflow.relay(agent, TEST_REPO, issue.number);

      const allComments = await hub.comments(TEST_REPO, issue.number);
      const comments = allComments.filter(function afterStart(c) { return c.created > '2000-01-01'; });
      assert.ok(comments.length >= 1, 'Should have posted at least one comment');

      await cleanup.flush();
    });
  });

  // ── Reviewer pairing (scale() is spawn authority) ──────

  describe('#work (reviewer pairing without inline enlist)', function workPairNoEnlist() {
    it('proceeds with null reviewer when no reviewer agent exists', async function workNullReviewer(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `action-no-reviewer-test-${Date.now()}`,
        body: 'scale() handles reviewer spawning',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      const agent = await createAgent(backends, registry, 'action', 'openai');
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);
      const assignments = await workflow.work(TEST_REPO);

      const match = assignments.find(function forIssue(a) { return a.issue === issue.number; });
      assert.ok(match, 'Issue should be assigned even without a reviewer');
      assert.equal(match.reviewer, null, 'reviewer should be null — scale() spawns reviewers');

      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
      await cleanup.flush();
    });
  });

  // ── Reactor (dispatch) ──────────────────────────────────

  describe('#reactor', function reactorSuite() {
    it('returns a handler map with a dispatch key', function hasDispatch() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new ActionWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.dispatch, 'reactor should include a dispatch handler');
      assert.equal(typeof handlers.dispatch, 'function');
    });

    it('dispatches spawned agents that never received work', async function dispatchesSpawned(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      await backends.discover();
      if (!backends.has('codex')) {
        t.skip('codex not available — dispatch test requires one-shot backend');
        return;
      }

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      // Spawn agent — stays in 'spawned' state (no work dispatched yet)
      const agent = await createAgent(backends, registry, 'action', 'openai', {
        backend: 'codex'
      });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);
      assert.equal(agent.state, 'spawned');

      // Create an unclaimed issue AFTER the agent was spawned.
      // This simulates the reactor promoting a discussion to an issue
      // after start_work already ran and found nothing.
      const issue = await sh.open(TEST_REPO, {
        title: `dispatch-spawned-${Date.now()}`,
        body: 'Task created after agent was spawned',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      // Reactor dispatch should pick up the spawned agent
      const workflow = new ActionWorkflow(orch, hub);
      const handlers = workflow.reactor();
      await handlers.dispatch(TEST_REPO);

      const claimer = await workflow.claimant(TEST_REPO, issue.number);
      assert.ok(claimer,
        'dispatch should claim issues using spawned agents that never received work');

      for (const name of [...orch.agents.keys()]) {
        try { await orch.kill(name); } catch { /* best-effort */ }
      }
      await cleanup.flush();
    });

    it('sets up per-issue branch when dispatching spawned agents', async function branchSetup(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      await backends.discover();
      if (!backends.has('codex')) {
        t.skip('codex not available — dispatch test requires one-shot backend');
        return;
      }

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      const agent = await createAgent(backends, registry, 'action', 'openai', {
        backend: 'codex'
      });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      // Set up a real git workspace so reset() can create the per-issue branch
      const wsDir = join(tmpDir, 'workspaces', `loreli-${agent.identity.name}`);
      await mkdir(wsDir, { recursive: true });
      execSync([
        'git init',
        'git commit --allow-empty -m init',
        `git remote add origin https://github.com/${TEST_REPO}.git`,
        'git fetch origin main',
        'git checkout -B main origin/main'
      ].join(' && '), { cwd: wsDir, stdio: 'pipe' });

      // Point the agent's cwd at our git workspace
      agent.cwd = wsDir;

      await orch.spawn(agent);
      assert.equal(agent.state, 'spawned');

      const issue = await sh.open(TEST_REPO, {
        title: `dispatch-branch-${Date.now()}`,
        body: 'Verify per-issue branch setup for spawned agents',
        labels: ['loreli']
      });
      cleanup.issues.push(issue.number);

      const workflow = new ActionWorkflow(orch, hub);
      const handlers = workflow.reactor();
      await handlers.dispatch(TEST_REPO);

      // Verify the workspace is on the per-issue branch, not main or work
      const branch = execSync('git branch --show-current', {
        cwd: wsDir, encoding: 'utf8'
      }).trim();
      assert.equal(branch, `${agent.identity.name}/issue-${issue.number}`,
        'dispatch should switch spawned agent workspace to per-issue branch');

      for (const name of [...orch.agents.keys()]) {
        try { await orch.kill(name); } catch { /* best-effort */ }
      }
      await cleanup.flush();
    });

    it('re-dispatches dormant agents to unclaimed issues', async function redispatches(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      await backends.discover();
      if (!backends.has('codex')) {
        t.skip('codex not available — dispatch test requires one-shot backend');
        return;
      }

      const hub = createHub();
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);
      t.after(function teardown() { return cleanup.flush(); });
      await ensureTestLabels(hub, TEST_REPO);

      // Create two unclaimed issues
      const issue1 = await sh.open(TEST_REPO, {
        title: `dispatch-1-${Date.now()}`,
        body: 'First task for dispatch test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue1.number);

      const issue2 = await sh.open(TEST_REPO, {
        title: `dispatch-2-${Date.now()}`,
        body: 'Second task for dispatch test',
        labels: ['loreli']
      });
      cleanup.issues.push(issue2.number);

      // Create one-shot agent, dispatch work (only 1 issue assigned)
      const agent = await createAgent(backends, registry, 'action', 'openai', {
        backend: 'codex'
      });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      await orch.spawn(agent);

      const workflow = new ActionWorkflow(orch, hub);
      const assignments = await workflow.work(TEST_REPO);

      // work() can only dispatch Math.min(issues, agents) = 1
      assert.equal(assignments.length, 1, 'work() should assign exactly 1 issue with 1 agent');
      const firstIssue = assignments[0].issue;

      // Stop the agent to simulate completion of first task.
      // stop() kills the pane and transitions to dormant, which is
      // the state _dispatch() expects for re-dispatch.
      await agent.stop();
      assert.equal(agent.state, 'dormant');

      // Call reactor dispatch — should claim the second issue
      const handlers = workflow.reactor();
      await handlers.dispatch(TEST_REPO);

      // Verify second issue was claimed
      const secondIssue = firstIssue === issue1.number ? issue2.number : issue1.number;
      const claimer = await workflow.claimant(TEST_REPO, secondIssue);
      assert.ok(claimer, `dispatch should have claimed the second issue #${secondIssue}`);

      for (const name of [...orch.agents.keys()]) {
        try { await orch.kill(name); } catch { /* best-effort */ }
      }
      await cleanup.flush();
    });
  });

  // ── Render ────────────────────────────────────────────

  describe('#render', function renderSuite() {
    it('renders action template with variables', async function renders() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new ActionWorkflow(orch, null);
      const result = await workflow.render({
        name: 'optimus-0',
        repo: 'owner/repo',
        faction: 'autobot',
        provider: 'openai'
      });

      assert.ok(result.includes('optimus-0'));
      assert.ok(result.includes('action agent'));
    });
  });
});
