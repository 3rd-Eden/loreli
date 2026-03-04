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
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ReviewWorkflow } from '../src/index.js';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { Config } from 'loreli/config';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { mark } from 'loreli/marker';
import {
  createHub, createAgent, skipWithoutBackends,
  resetTestSession, killTestSession, skipWithoutToken, TEST_REPO
} from 'loreli/test-utils';

/**
 * Enhance a hub stub with comment tracking for optimistic claim tests.
 * Posts are stored in an internal array that `comments()` returns,
 * simulating real GitHub behavior where posted comments appear on read.
 *
 * Base may include comments() to seed comments (e.g. proof-of-life for
 * eviction tests). Base may include reviews() and comment(); if absent,
 * defaults are provided so scan/check paths do not crash.
 *
 * @param {object} base - Base hub stub with pulls(), files(), etc.
 * @returns {object} Enhanced hub stub with as(), comments(), comment(), reviews().
 */
function claimAware(base) {
  const posted = new Map();
  const commentImpl = async function comment(repo, number, body) {
    if (!posted.has(number)) posted.set(number, []);
    posted.get(number).push({ body, author: 'test' });
  };
  return {
    ...base,
    comment: base.comment ?? commentImpl,
    reviews: base.reviews ?? (async () => []),
    comments: async function comments(repo, number) {
      const existing = typeof base.comments === 'function'
        ? await base.comments(repo, number)
        : [];
      const posts = posted.get(number) ?? [];
      return [...(Array.isArray(existing) ? existing : []), ...posts];
    },
    as: function as() {
      return {
        comment: async function comment(repo, number, body) {
          if (!posted.has(number)) posted.set(number, []);
          posted.get(number).push({ body, author: 'test' });
        }
      };
    }
  };
}

/**
 * Run a git command and return trimmed stdout.
 *
 * @param {string[]} args - Git arguments.
 * @returns {string} Trimmed stdout.
 */
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

/**
 * Create a reviewer workspace backed by a local bare remote that contains
 * the base branch and the PR head branch scan() expects to fetch.
 *
 * review.scan() now checks out the PR branch before dispatching so the
 * reviewer sees the real diff in a git-backed workspace. These tests use
 * fake hub data, so they must also create matching local git fixtures.
 *
 * @param {string} root - Temporary directory for the test.
 * @param {string} name - Fixture name prefix.
 * @param {string} head - PR branch name to push to origin.
 * @param {string} [base='main'] - Base branch name.
 * @returns {Promise<string>} Clone path for the reviewer workspace.
 */
async function reviewWorkspace(root, name, head, base = 'main') {
  const bare = join(root, `${name}-remote.git`);
  const setup = join(root, `${name}-setup`);
  const clone = join(root, `${name}-clone`);

  git(['init', '--bare', bare]);
  git(['clone', bare, setup]);
  git(['-C', setup, 'config', 'user.email', 'review-tests@example.com']);
  git(['-C', setup, 'config', 'user.name', 'Review Tests']);

  await writeFile(join(setup, 'README.md'), `${name} base\n`);
  git(['-C', setup, 'add', '-A']);
  git(['-C', setup, 'commit', '-m', 'initial']);
  git(['-C', setup, 'branch', '-M', base]);
  git(['-C', setup, 'push', 'origin', base]);

  git(['-C', setup, 'checkout', '-b', head]);
  await writeFile(join(setup, 'review-target.js'), `export const branch = ${JSON.stringify(head)};\n`);
  git(['-C', setup, 'add', '-A']);
  git(['-C', setup, 'commit', '-m', 'review target']);
  git(['-C', setup, 'push', 'origin', head]);

  git(['clone', '--single-branch', '--branch', base, bare, clone]);
  return clone;
}

describe('ReviewWorkflow', { concurrency: 1 }, function reviewSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;

  after(async function suiteTeardown() {
    await killTestSession();
  });

  let config;

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-review-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
    config = new Config();
    config.merge({ workflows: { risk: { skip: true } } });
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
        backendRegistry: backends, storage, config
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

    it('reactor returns scan, forward, land, review-reap handlers', function reactorHandlers() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      const workflow = new ReviewWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.scan, 'should have scan handler');
      assert.ok(handlers.forward, 'should have forward handler');
      assert.ok(handlers.land, 'should have land handler');
      assert.ok(handlers['review-reap'], 'should have review-reap handler');
    });
  });

  // ── Scan ────────────────────────────────────────────────

  describe('#scan', function scanSuite() {
    it('falls back to same-side reviewer when only one side is available', async function scanSingleSideFallback() {
      const hub = claimAware({
        pulls: async function pulls() {
          return [{
            number: 42,
            head: 'action-0/issue-1',
            base: 'main',
            title: 'Single-side PR',
            body: 'Closes #1',
            labels: []
          }];
        },
        files: async function files() {
          return [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }];
        }
      });

      const cfg = new Config();
      cfg.merge({ workflows: { risk: { skip: true } } });

      const localBackends = new BackendRegistry();
      localBackends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
      localBackends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      localBackends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: localBackends,
        storage,
        config: cfg
      });

      const action = {
        identity: { name: 'action-0', provider: 'openai', labels: function labels() { return ['loreli']; } },
        role: 'action',
        state: 'working'
      };

      const sent = [];
      const reviewerCwd = await reviewWorkspace(tmpDir, 'single-side', `${action.identity.name}/issue-1`);
      const reviewer = {
        identity: { name: 'reviewer-0', provider: 'openai', faction: 'autobots', model: 'gpt-5.1-codex', labels: function labels() { return ['loreli']; } },
        role: 'reviewer',
        state: 'spawned',
        cwd: reviewerCwd,
        async send(prompt) { sent.push(prompt); }
      };

      orch.agents.set(action.identity.name, action);
      orch.agents.set(reviewer.identity.name, reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 1, 'single-side mode should dispatch an available same-side reviewer');
      assert.equal(dispatched[0].reviewer, reviewer.identity.name);
      assert.equal(sent.length, 1, 'reviewer should receive one prompt');
      assert.ok(workflow._watched.has(42), 'PR should be tracked after dispatch');
    });

    it('dispatches reviewer for new PRs', async function scanDispatches(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'dispatches', `${action.identity.name}/issue-1`);

      const hub = claimAware({
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: 'Closes #1' }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }]
      });

      const dispatchConfig = new Config();
      dispatchConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: dispatchConfig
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
      reviewer.cwd = await reviewWorkspace(tmpDir, 'tracked', `${action.identity.name}/issue-1`);

      const hub = claimAware({
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test', body: '' }],
        files: async () => []
      });

      const trackedConfig = new Config();
      trackedConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: trackedConfig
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

    it('matches PRs to dormant action agents', async function scanMatchesDormant(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'dormant', `${action.identity.name}/work`);

      const hub = claimAware({
        pulls: async () => [{ number: 55, head: `${action.identity.name}/work`, base: 'main', title: 'Test PR', body: 'Auto-created' }],
        files: async () => [{ filename: 'solution.js', status: 'added', additions: 5, deletions: 0 }]
      });

      const dormantConfig = new Config();
      dormantConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: dormantConfig
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      // Simulate agent stops (dormant) but stays registered in the orchestrator
      // so scan() can still match PRs.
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
      reviewer.cwd = await reviewWorkspace(tmpDir, 'reassign', `${action.identity.name}/issue-1`);

      const hub = claimAware({
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: 'Closes #1' }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }]
      });

      const reassignConfig = new Config();
      reassignConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: reassignConfig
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
      replacement.cwd = await reviewWorkspace(tmpDir, 'reassign-replacement', `${action.identity.name}/issue-1`);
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
      reviewer.cwd = await reviewWorkspace(tmpDir, 'stalled', `${action.identity.name}/issue-5`);

      const hub = claimAware({
        pulls: async () => [{ number: 77, head: `${action.identity.name}/issue-5`, base: 'main', title: 'Test PR', body: 'Closes #5' }],
        files: async () => [{ filename: 'app.js', status: 'modified', additions: 3, deletions: 1 }],
        comments: async (repo, number) => {
          if (number === 77) {
            return [{
              body: mark('proof-of-life', {
                agent: reviewer.identity.name,
                ts: String(Date.now() - 400000)
              }),
              created_at: new Date(Date.now() - 400000).toISOString()
            }];
          }
          return [];
        }
      });

      const config = new Config();
      config.merge({ timeouts: { stall: 200 }, workflows: { risk: { skip: true } } });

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

    it('skips PRs without risk label when risk assessment is enabled', async function scanSkipsUnlabeled(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'low-risk', `${action.identity.name}/issue-1`);

      const hub = claimAware({
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: '', labels: [] }],
        files: async () => []
      });

      // Risk assessment enabled (no workflows.risk.skip override)
      const riskConfig = new Config();

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: riskConfig
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 0,
        'scan() must skip PRs without a risk label when risk assessment is enabled');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('dispatches reviewer for PRs with loreli:low-risk label', async function scanDispatchesWithLabel(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'medium-risk', `${action.identity.name}/issue-1`);

      const hub = claimAware({
        pulls: async () => [{
          number: 42,
          head: `${action.identity.name}/issue-1`,
          base: 'main', title: 'Test PR', body: '',
          labels: [{ name: 'loreli:low-risk' }]
        }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }]
      });

      // Risk assessment enabled (no workflows.risk.skip override)
      const riskConfig = new Config();

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: riskConfig
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 1,
        'scan() must dispatch reviewer for PRs with a risk label');
      assert.equal(dispatched[0].pr, 42);

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('skips PRs with loreli:critical-risk label', async function scanSkipsCritical(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'preserve-rounds', `${action.identity.name}/issue-8`);

      const hub = claimAware({
        pulls: async () => [{
          number: 42,
          head: `${action.identity.name}/issue-1`,
          base: 'main', title: 'Test PR', body: '',
          labels: [{ name: 'loreli:critical-risk' }]
        }],
        files: async () => []
      });

      // Risk assessment enabled
      const riskConfig = new Config();

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: riskConfig
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 0,
        'scan() must skip CRITICAL risk PRs — they are escalated to HITL by RiskWorkflow');
      assert.ok(workflow._completed.has(42),
        'CRITICAL PRs should be added to _completed to prevent re-processing');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('escalates PRs with loreli:risk-unassessed label to HITL', async function scanEscalatesUnassessed(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = claimAware({
        pulls: async () => [{
          number: 42,
          head: `${action.identity.name}/issue-1`,
          base: 'main', title: 'Test PR', body: '',
          labels: [{ name: 'loreli:risk-unassessed' }]
        }],
        files: async () => []
      });

      const riskConfig = new Config();

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: riskConfig
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 0,
        'scan() must not dispatch reviewer for unassessed PRs');
      assert.ok(workflow._completed.has(42),
        'unassessed PRs should be added to _completed after HITL escalation');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('attaches risk context for medium-risk PRs', async function scanAttachesMediumContext(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'medium-risk', `${action.identity.name}/issue-1`);
      const { mark: mkr } = await import('loreli/marker');

      const riskBody = `${mkr('risk', { level: 'MEDIUM' })}\nSome concerns about scope.`;
      const hub = claimAware({
        pulls: async () => [{
          number: 42,
          head: `${action.identity.name}/issue-1`,
          base: 'main', title: 'Test PR', body: '',
          labels: [{ name: 'loreli:medium-risk' }]
        }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }],
        comments: async () => [{ body: riskBody }]
      });

      // Risk assessment enabled
      const riskConfig = new Config();

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: riskConfig
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 1,
        'scan() should dispatch reviewer for medium-risk PRs');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('skips PR when checkout throws', async function scanSkipsOnCheckoutFailure(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const badCwd = join(tmpDir, 'no-git-review');
      await mkdir(badCwd, { recursive: true });

      const sent = [];
      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = badCwd;
      reviewer.send = async function send(prompt) { sent.push(prompt); };

      const hub = claimAware({
        pulls: async () => [{
          number: 88,
          head: `${action.identity.name}/issue-1`,
          base: 'main',
          title: 'Checkout test',
          body: '',
          labels: [{ name: 'loreli:low-risk' }]
        }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 5, deletions: 0 }]
      });

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: backends,
        storage,
        config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      const dispatched = await workflow.scan('owner/repo');

      assert.equal(dispatched.length, 0, 'reviewer should NOT be dispatched when checkout throws');
      assert.equal(sent.length, 0, 'reviewer should not receive send() when checkout throws');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('preserves round count across reviewer evictions', async function scanPreservesRounds(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'preserve-rounds', `${action.identity.name}/issue-8`);

      const hub = claimAware({
        pulls: async () => [{ number: 33, head: `${action.identity.name}/issue-8`, base: 'main', title: 'Test', body: '' }],
        files: async () => []
      });

      const evictionConfig = new Config();
      evictionConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: evictionConfig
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
      replacement.cwd = await reviewWorkspace(tmpDir, 'preserve-rounds-replacement', `${action.identity.name}/issue-8`);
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

      config.merge({
        workflows: {
          action: { prompt: 'action-rules.md' },
          reviewer: { prompt: 'reviewer-rules.md' }
        }
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'completed-scan', `${action.identity.name}/issue-1`);

      const sent = [];
      action.send = async function send(prompt) { sent.push(prompt); };
      const readPaths = [];

      const hub = {
        reviews: async function reviews() {
          return [{ id: 1, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix the tests', submitted: new Date().toISOString() }];
        },
        read: async function read(repo, path) {
          readPaths.push(path);
          if (path === 'action-rules.md') return { content: 'Action-only custom prompt.' };
          if (path === 'reviewer-rules.md') return { content: 'Reviewer-only custom prompt.' };
          return null;
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow.orchestrator.repo = 'owner/repo';
      workflow._watched = new Map([[55, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      const forwarded = await workflow.forward('owner/repo');
      assert.equal(forwarded.length, 1);
      assert.equal(forwarded[0].pr, 55);
      assert.equal(forwarded[0].action, action.identity.name);
      assert.equal(workflow._watched.get(55).rounds, 1);
      assert.equal(sent.length, 1, 'forward should dispatch one prompt to the action agent');
      assert.ok(readPaths.includes('action-rules.md'),
        'cross-role forward must resolve workflows.action.prompt');
      assert.ok(!readPaths.includes('reviewer-rules.md'),
        'cross-role forward must not resolve workflows.reviewer.prompt');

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
        backendRegistry: backends, storage, config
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
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[88, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      // First forward should relay the review
      const first = await workflow.forward('owner/repo');
      assert.equal(first.length, 1, 'first tick should relay feedback');

      // Second forward with the SAME review must be skipped — the agent
      // is already working on it.
      const second = await workflow.forward('owner/repo');
      assert.equal(second.length, 0,
        'second tick must skip — same review already relayed');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('nudges action agent when PR has merge conflict', async function forwardConflictNudge() {
      const sent = [];
      const hub = {
        reviews: async function reviews() { return []; },
        pull: async function pull() {
          return { number: 10, headSha: 'sha-1', base: 'main', mergeable: false, mergeableState: 'dirty' };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const action = {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working',
        async send(prompt) { sent.push(prompt); }
      };
      orch.agents.set('action-0', action);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[10, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      await workflow.forward('owner/repo');

      assert.equal(sent.length, 1, 'should send one conflict nudge');
      assert.ok(sent[0].includes('merge conflicts'), 'nudge should mention merge conflicts');
      assert.equal(workflow._watched.get(10).conflictNotifiedSha, 'sha-1',
        'should track notified sha to prevent re-nudging');
    });

    it('skips conflict nudge when mergeable is null', async function forwardConflictSkipsNull() {
      const sent = [];
      const hub = {
        reviews: async function reviews() { return []; },
        pull: async function pull() {
          return { number: 11, headSha: 'sha-2', base: 'main', mergeable: null, mergeableState: null };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const action = {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working',
        async send(prompt) { sent.push(prompt); }
      };
      orch.agents.set('action-0', action);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[11, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      await workflow.forward('owner/repo');
      assert.equal(sent.length, 0, 'should not nudge when mergeable is null');
    });

    it('deduplicates conflict nudge by headSha', async function forwardConflictDedup() {
      const sent = [];
      const hub = {
        reviews: async function reviews() { return []; },
        pull: async function pull() {
          return { number: 12, headSha: 'sha-3', base: 'main', mergeable: false, mergeableState: 'dirty' };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const action = {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working',
        async send(prompt) { sent.push(prompt); }
      };
      orch.agents.set('action-0', action);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[12, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      await workflow.forward('owner/repo');
      assert.equal(sent.length, 1, 'first tick should nudge');

      await workflow.forward('owner/repo');
      assert.equal(sent.length, 1, 'second tick with same sha must not re-nudge');
    });

    it('clears conflict tracking when PR becomes mergeable', async function forwardConflictClears() {
      let mergeable = false;
      const hub = {
        reviews: async function reviews() { return []; },
        pull: async function pull() {
          return { number: 13, headSha: 'sha-4', base: 'main', mergeable, mergeableState: mergeable ? 'clean' : 'dirty' };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const action = {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working',
        async send() {}
      };
      orch.agents.set('action-0', action);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[13, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      await workflow.forward('owner/repo');
      assert.equal(workflow._watched.get(13).conflictNotifiedSha, 'sha-4');

      mergeable = true;
      await workflow.forward('owner/repo');
      assert.equal(workflow._watched.get(13).conflictNotifiedSha, null,
        'should clear conflict marker when PR is mergeable again');
    });

  });

  // ── Land ────────────────────────────────────────────────

  describe('#land', function landSuite() {
    it('blocks same-side approvals in dual-side mode', async function landBlocksSameSideDual() {
      let merged = false;
      const hub = {
        reviews: async function reviews() {
          return [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }];
        },
        merge: async function merge() { merged = true; },
        issues: async function issues() { return []; },
        as() { return { async comment() {} }; }
      };

      const localBackends = new BackendRegistry();
      localBackends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
      localBackends.backends.set('claude', { cls: null, provider: 'anthropic', binary: 'claude' });
      localBackends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      localBackends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });
      localBackends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: localBackends,
        storage,
        config
      });
      orch.kill = async function fakeKill(name) { orch.agents.delete(name); };

      orch.agents.set('action-0', {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });
      orch.agents.set('reviewer-0', {
        identity: { name: 'reviewer-0', provider: 'openai' },
        role: 'reviewer',
        state: 'working'
      });

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');
      assert.deepEqual(landed, [], 'dual-side mode must reject same-side approvals');
      assert.equal(merged, false, 'hub.merge must not be called');
      assert.ok(workflow._watched.has(99), 'PR should remain tracked when merge is blocked');
    });

    it('allows same-side approvals in single-side mode when identities differ', async function landAllowsSingleSide() {
      let merged = false;
      const hub = {
        reviews: async function reviews() {
          return [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }];
        },
        merge: async function merge() { merged = true; },
        issues: async function issues() { return []; },
        as() { return { async comment() {} }; }
      };

      const localBackends = new BackendRegistry();
      localBackends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
      localBackends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      localBackends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: localBackends,
        storage,
        config
      });
      orch.kill = async function fakeKill(name) { orch.agents.delete(name); };

      orch.agents.set('action-0', {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });
      orch.agents.set('reviewer-0', {
        identity: { name: 'reviewer-0', provider: 'openai' },
        role: 'reviewer',
        state: 'working'
      });

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[100, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');
      assert.equal(landed.length, 1, 'single-side mode should merge with distinct reviewer/action identities');
      assert.equal(landed[0].merged, true);
      assert.equal(merged, true, 'hub.merge should be called');
    });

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
        backendRegistry: backends, storage, config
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

      // land() kills both the PR's reviewer and its associated action agent
      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should already be killed by land()');
      assert.ok(!orch.agents.has(reviewer.identity.name),
        'reviewer should already be killed by land()');
    });

    it('closes linked open issues after merge when PR base is not default branch', async function landClosesLinkedIssuesOnNonDefaultBase() {
      let merged = false;
      const closed = [];
      const hub = {
        reviews: async function reviews() {
          return [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }];
        },
        merge: async function merge() { merged = true; },
        pull: async function pull() {
          return {
            number: 280,
            base: 'loreli',
            body: 'Closes #279\nFixes #280'
          };
        },
        repo: async function repo() {
          return { default_branch: 'main' };
        },
        issue: async function issue(repo, number) {
          return { number, state: number === 279 ? 'open' : 'closed' };
        },
        update: async function update(repo, number, fields) {
          closed.push({ number, fields });
          return { number, state: 'closed' };
        },
        as() { return { async comment() {} }; }
      };

      const localBackends = new BackendRegistry();
      localBackends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
      localBackends.backends.set('claude', { cls: null, provider: 'anthropic', binary: 'claude' });
      localBackends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      localBackends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });
      localBackends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: localBackends,
        storage,
        config
      });
      orch.kill = async function fakeKill(name) { orch.agents.delete(name); };

      orch.agents.set('action-0', {
        identity: { name: 'action-0', provider: 'openai' },
        role: 'action',
        state: 'working'
      });
      orch.agents.set('reviewer-0', {
        identity: { name: 'reviewer-0', provider: 'anthropic' },
        role: 'reviewer',
        state: 'working'
      });

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[280, { agent: 'action-0', reviewer: 'reviewer-0', rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');
      assert.equal(landed.length, 1, 'land should return merged entry');
      assert.equal(landed[0].merged, true, 'PR should merge');
      assert.equal(merged, true, 'hub.merge should be called');
      assert.equal(closed.length, 1, 'only open linked issues should be closed');
      assert.equal(closed[0].number, 279, 'linked open issue should be closed');
      assert.equal(closed[0].fields.state, 'closed', 'issue should be closed via issue.update');
    });

    it('does not force-close linked issues when PR targets default branch', async function landSkipsCloseOnDefaultBase() {
      const closed = [];
      const hub = {
        reviews: async function reviews() {
          return [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }];
        },
        merge: async function merge() {},
        pull: async function pull() {
          return {
            number: 281,
            base: 'main',
            body: 'Closes #281'
          };
        },
        repo: async function repo() {
          return { default_branch: 'main' };
        },
        issue: async function issue(repo, number) {
          return { number, state: 'open' };
        },
        update: async function update(repo, number, fields) {
          closed.push({ number, fields });
          return { number, state: 'closed' };
        },
        as() { return { async comment() {} }; }
      };

      const localBackends = new BackendRegistry();
      localBackends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
      localBackends.backends.set('claude', { cls: null, provider: 'anthropic', binary: 'claude' });
      localBackends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      localBackends.discovered.set('claude', { name: 'claude', provider: 'anthropic', binary: 'claude' });
      localBackends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: localBackends,
        storage,
        config
      });
      orch.kill = async function fakeKill(name) { orch.agents.delete(name); };

      orch.agents.set('action-1', {
        identity: { name: 'action-1', provider: 'openai' },
        role: 'action',
        state: 'working'
      });
      orch.agents.set('reviewer-1', {
        identity: { name: 'reviewer-1', provider: 'anthropic' },
        role: 'reviewer',
        state: 'working'
      });

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[281, { agent: 'action-1', reviewer: 'reviewer-1', rounds: 0 }]]);

      await workflow.land('owner/repo');
      assert.equal(closed.length, 0,
        'default-branch merges should rely on GitHub auto-close and not force-close issues');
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
        backendRegistry: backends, storage, config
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

      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should be killed by land() — its PR was finalized');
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
        backendRegistry: backends, storage, config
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

      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should be killed by land() — its PR was finalized');
    });
    it('applies HITL labels and posts comment when merge fails', async function landMergeFail(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const mergeError = new Error('405 - Method Not Allowed');
      mergeError.status = 405;

      const labeled = [];
      let postedComment = '';
      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => { throw mergeError; },
        label: async (repo, number, names) => { labeled.push(...names); },
        issues: async () => [],
        as() {
          return {
            async comment(repo, number, body) { postedComment = body; }
          };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[88, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      const landed = await workflow.land('owner/repo');

      assert.ok(!workflow._watched.has(88),
        'PR must be removed from _watched after merge failure to prevent infinite retry');
      assert.ok(workflow._completed.has(88),
        'PR must be added to _completed after merge failure');
      assert.ok(labeled.includes('loreli:needs-attention'),
        `merge failure must apply loreli:needs-attention, got: ${labeled.join(', ')}`);
      assert.ok(labeled.includes('loreli:merge-failed'),
        `merge failure must apply loreli:merge-failed, got: ${labeled.join(', ')}`);
      assert.ok(postedComment.includes(mergeError.message),
        'merge failure must post comment with error message');
      const { has } = await import('loreli/marker');
      assert.ok(has(postedComment, 'hitl'),
        'merge failure comment must include hitl marker');
      assert.equal(landed.length, 1, 'should return a landed entry');
      assert.equal(landed[0].merged, false, 'merged should be false on failure');

      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should be killed by land() — its PR was finalized');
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
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      await workflow.land('owner/repo');

      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should be killed — its PR was merged');
    });

    it('kills the PR owner action agent even when open issues remain', async function landKillsPROwner(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {},
        issues: async () => [{ number: 5, labels: [{ name: 'loreli' }] }],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: action.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      await workflow.land('owner/repo');

      assert.ok(!orch.agents.has(action.identity.name),
        'action agent must be killed when its PR is finalized — open issues do not prevent cleanup');
    });

    it('does not kill unrelated action agents when a PR finalizes', async function landSparesUnrelated(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const prOwner = await createAgent(backends, registry, 'action', 'openai');
      const unrelated = await createAgent(backends, registry, 'action', 'anthropic');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const hub = {
        reviews: async () => [{ id: 1, state: 'APPROVED', author: 'test', submitted: new Date().toISOString() }],
        merge: async () => {},
        issues: async () => [],
        as() { return { async comment() {} }; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(prOwner);
      await orch.spawn(unrelated);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[99, { agent: prOwner.identity.name, reviewer: reviewer.identity.name, rounds: 0 }]]);

      await workflow.land('owner/repo');

      assert.ok(!orch.agents.has(prOwner.identity.name),
        'action agent associated with the landed PR should be killed');
      assert.ok(!orch.agents.has(reviewer.identity.name),
        'reviewer should be killed');
      assert.ok(orch.agents.has(unrelated.identity.name),
        'unrelated action agent must survive — it is working on a different issue');

      await orch.kill(unrelated.identity.name);
    });

    it('scan does not re-add PRs that failed to merge', async function scanSkipsCompleted(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      reviewer.cwd = await reviewWorkspace(tmpDir, 'completed-scan', `${action.identity.name}/work`);

      // Hub: PR is still open, approved, but merge fails with 405
      const hub = claimAware({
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
      });

      const completedConfig = new Config();
      completedConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: completedConfig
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

      assert.ok(!orch.agents.has(action.identity.name),
        'action agent should be killed by land() — its PR was finalized');
    });
  });

  // ── Escalation ──────────────────────────────────────────

  describe('#_escalate', function escalateSuite() {
    it('escalates exactly at maxRounds, not one round after', async function escalatesAtMaxRounds(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      let approvedVia = null;
      const labeled = [];
      let postedComment = '';
      const review = { id: 50, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Needs work', submitted: new Date().toISOString() };
      const hub = {
        reviews: async () => [review],
        label: async (repo, number, names) => { labeled.push(...names); },
        unlabel: async () => {},
        as() {
          return {
            async review(repo, number, opts) { approvedVia = opts.event; },
            async discuss() {},
            async comment(repo, number, body) { postedComment = body; }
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

      // After round 3 (the max), HITL escalation must have triggered.
      // No auto-approval — apply loreli:needs-attention + loreli:escalated,
      // post HITL comment, and do NOT submit APPROVE review.
      assert.equal(approvedVia, null,
        'escalation must NOT auto-approve — no APPROVE review submitted');
      assert.ok(labeled.includes('loreli:needs-attention'),
        `escalation must apply loreli:needs-attention, got: ${labeled.join(', ')}`);
      assert.ok(labeled.includes('loreli:escalated'),
        `escalation must apply loreli:escalated, got: ${labeled.join(', ')}`);
      const { has } = await import('loreli/marker');
      assert.ok(has(postedComment, 'hitl'),
        'escalation must post HITL comment with hitl marker');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('HITL escalation uses hub.as() scoping for comment when no reviewers', async function escalateScopesHub(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      let scopedCommentCalled = false;
      const review = { id: 88, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Needs changes', submitted: new Date().toISOString() };

      // Hub that requires scoping — direct review() throws. With HITL escalation
      // (no reviewers), we must NOT call review() at all — we post comment via as().
      const hub = {
        reviews: async () => [review],
        review() { throw new Error('hub.review() requires scoping — call hub.as(identity, role) first'); },
        label: async () => {},
        unlabel: async () => {},
        as() {
          return {
            async review() { throw new Error('must not call review — no auto-approval'); },
            async discuss() {},
            async comment() { scopedCommentCalled = true; }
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

      assert.ok(scopedCommentCalled,
        '_escalate must post HITL comment via hub.as(identity, role).comment() — no APPROVE review');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('HITL escalation when maxRounds exceeded and no human reviewers configured', async function forwardEscalates(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let approvedVia = null;
      const labeled = [];
      let postedComment = '';
      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const review = { id: 99, state: 'CHANGES_REQUESTED', author: reviewer.identity.name, body: 'Fix this', submitted: new Date().toISOString() };
      const hub = {
        reviews: async () => [review],
        label: async (repo, number, names) => { labeled.push(...names); },
        unlabel: async () => {},
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        as() {
          return {
            async review(repo, number, opts) { approvedVia = opts.event; },
            async discuss() {},
            async comment(repo, number, body) { postedComment = body; }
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

      await workflow.forward('owner/repo');

      // HITL escalation without human reviewers: no auto-approval.
      // Apply loreli:needs-attention + loreli:escalated, post HITL comment.
      assert.equal(approvedVia, null,
        '_escalate must NOT auto-approve when no human reviewers — no APPROVE review');
      assert.ok(labeled.includes('loreli:needs-attention'),
        `escalate must apply loreli:needs-attention, got: ${labeled.join(', ')}`);
      assert.ok(labeled.includes('loreli:escalated'),
        `escalate must apply loreli:escalated, got: ${labeled.join(', ')}`);
      assert.ok(!labeled.includes('loreli:approved'),
        'escalate must NOT apply loreli:approved');
      const { has } = await import('loreli/marker');
      assert.ok(has(postedComment, 'hitl'),
        'escalate must post HITL comment with hitl marker');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });
  });

  // ── Gate ────────────────────────────────────────────────

  describe('#hitl', function hitlSuite() {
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
      await assert.rejects(() => workflow.hitl(TEST_REPO, 1), { message: /No reviewers/ });
    });

    it('requests review and kills agents', async function gateRequestsReview(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const config = new Config();
      config.merge({ reviewers: ['test-reviewer'] });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const workflow = new ReviewWorkflow(orch, hub);

      try {
        const result = await workflow.hitl(TEST_REPO, 1);
        assert.ok(result.reviewers);
        assert.ok(result.hitlAt);
        assert.equal(orch.agents.size, 0, 'agents should be killed after HITL');
      } catch (err) {
        assert.ok(
          err.message.includes('review') || err.message.includes('Not Found') ||
          err.message.includes('client identity'),
          `Unexpected gate error: ${err.message}`
        );
      }
    });
  });

  // ── Hydrate ──────────────────────────────────────────

  describe('#hydrate', function hydrateSuite() {
    it('populates _watched from PRs with review-claim markers', async function hydrateWatched() {
      const hub = claimAware({
        pulls: async () => [{
          number: 42, head: 'optimus-0/issue-1', base: 'main',
          title: 'Test PR', labels: []
        }],
        comments: async () => [{
          body: `${mark('review-claim', { agent: 'megatron-0' })}`,
          created: new Date().toISOString()
        }],
        reviews: async () => [
          { state: 'CHANGES_REQUESTED' },
          { state: 'CHANGES_REQUESTED' }
        ]
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._watched.has(42), 'PR #42 should be in _watched');
      const tracking = workflow._watched.get(42);
      assert.equal(tracking.agent, 'optimus-0');
      assert.equal(tracking.reviewer, 'megatron-0');
      assert.equal(tracking.rounds, 2, 'should derive rounds from CHANGES_REQUESTED reviews');
    });

    it('populates _completed from PRs with terminal labels', async function hydrateCompleted() {
      const hub = {
        pulls: async () => [{
          number: 10, head: 'a/issue-1', labels: [{ name: 'loreli:needs-attention' }]
        }, {
          number: 20, head: 'b/issue-2', labels: [{ name: 'loreli:escalated' }]
        }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._completed.has(10), 'PR #10 with needs-attention should be completed');
      assert.ok(workflow._completed.has(20), 'PR #20 with escalated should be completed');
      assert.equal(workflow._watched.size, 0);
    });

    it('moves _watched to _completed when PR closes between ticks', async function hydrateClosed() {
      const hub = {
        pulls: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched.set(42, {
        agent: 'a', reviewer: 'b', rounds: 0, dispatchedAt: Date.now()
      });

      await workflow.hydrate('owner/repo');

      assert.ok(!workflow._watched.has(42), 'PR should be removed from _watched');
      assert.ok(workflow._completed.has(42), 'PR should be moved to _completed');
    });

    it('skips PRs already tracked locally', async function hydrateSkipsKnown() {
      const hub = {
        pulls: async () => [{
          number: 42, head: 'a/issue-1', labels: []
        }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched.set(42, {
        agent: 'a', reviewer: 'b', rounds: 5, dispatchedAt: Date.now()
      });

      await workflow.hydrate('owner/repo');

      assert.equal(workflow._watched.get(42).rounds, 5,
        'existing tracking should not be overwritten');
    });

    it('hydrate prunes stale _completed entries', async function hydratePrunesCompleted() {
      const hub = {
        pulls: async () => []
      };

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: backends,
        storage,
        config
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._completed.set(1, Date.now() - ReviewWorkflow.PRUNE_TTL - 1000);
      wf._completed.set(2, Date.now());

      await wf.hydrate('owner/repo');

      assert.ok(!wf._completed.has(1), 'old entry should be pruned');
      assert.ok(wf._completed.has(2), 'recent entry should remain');
    });

    it('includes hydrate in reactor handler map', function reactorHasHydrate() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      const workflow = new ReviewWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers['review-hydrate'], 'should have review-hydrate handler');
      assert.equal(typeof handlers['review-hydrate'], 'function');
    });

    it('restores lastReviewId from feedback marker and CHANGES_REQUESTED reviews', async function hydrateLastReviewId() {
      const reviewSubmitted = new Date(Date.now() - 60000).toISOString();
      const feedbackCreated = new Date(Date.now() - 30000).toISOString();
      const hub = claimAware({
        pulls: async () => [{
          number: 42,
          head: 'optimus-0/issue-1',
          base: 'main',
          title: 'Test PR',
          labels: []
        }],
        comments: async () => [
          {
            body: `${mark('review-claim', { agent: 'megatron-0' })}`,
            created: new Date(Date.now() - 120000).toISOString()
          },
          {
            body: `${mark('feedback', { category: 'architecture', confidence: '0.95', provider: 'anthropic' })}`,
            created: feedbackCreated
          }
        ],
        reviews: async () => [
          { id: 101, state: 'CHANGES_REQUESTED', submitted: reviewSubmitted },
          { id: 102, state: 'CHANGES_REQUESTED', submitted: new Date().toISOString() }
        ]
      });

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: backends,
        storage,
        config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._watched.has(42), 'PR #42 should be in _watched');
      const tracking = workflow._watched.get(42);
      assert.equal(tracking.lastReviewId, 101,
        'should restore lastReviewId from CHANGES_REQUESTED review before feedback marker');
    });
  });

  // ── Reap (HITL Timeout) ────────────────────────────────

  describe('#reap', function reapSuite() {
    it('marks stale PRs when HITL timeout exceeded', async function reapStale() {
      const labeled = [];
      let postedComment = '';
      const { mark: mkr, has: hs } = await import('loreli/marker');

      const hub = {
        pulls: async () => [{
          number: 42,
          labels: [{ name: 'loreli:needs-attention' }]
        }],
        comments: async () => [{
          body: `${mkr('hitl')}\n**Needs human attention**`,
          created_at: new Date(Date.now() - 4 * 86400000).toISOString()
        }],
        label: async (repo, number, names) => { labeled.push(...names); },
        as() {
          return {
            async comment(repo, number, body) { postedComment = body; }
          };
        }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 }, reviewers: ['alice'] });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      orch.clientIdentity = { name: 'test-client', provider: 'test' };

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.reap('owner/repo');

      assert.ok(labeled.includes('loreli:stale'),
        'reap must apply loreli:stale when HITL timeout exceeded');
      assert.ok(postedComment.includes('HITL reminder'),
        'reap must post a reminder comment');
      assert.ok(postedComment.includes('@alice'),
        'reap must mention configured reviewers');
    });

    it('skips PRs within HITL timeout', async function reapWithinTimeout() {
      const labeled = [];
      const { mark: mkr } = await import('loreli/marker');

      const hub = {
        pulls: async () => [{
          number: 42,
          labels: [{ name: 'loreli:needs-attention' }]
        }],
        comments: async () => [{
          body: `${mkr('hitl')}\n**Needs human attention**`,
          created_at: new Date(Date.now() - 60000).toISOString()
        }],
        label: async (repo, number, names) => { labeled.push(...names); }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.reap('owner/repo');

      assert.equal(labeled.length, 0,
        'reap must not label PRs within the timeout period');
    });

    it('skips PRs already marked loreli:stale', async function reapSkipsStale() {
      let commentsCalled = false;
      const { mark: mkr } = await import('loreli/marker');

      const hub = {
        pulls: async () => [{
          number: 42,
          labels: [{ name: 'loreli:needs-attention' }, { name: 'loreli:stale' }]
        }],
        comments: async () => { commentsCalled = true; return []; }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.reap('owner/repo');

      assert.ok(!commentsCalled,
        'reap must skip PRs already labeled loreli:stale — no API calls needed');
    });

    it('is a no-op when hitl.timeout is null', async function reapDisabled() {
      let pullsCalled = false;

      const hub = {
        pulls: async () => { pullsCalled = true; return []; }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: null } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, hub);
      await workflow.reap('owner/repo');

      assert.ok(!pullsCalled,
        'reap must be a no-op when hitl.timeout is null (disabled)');
    });
  });

  // ── Render ────────────────────────────────────────────

  describe('#render', function renderSuite() {
    it('renders reviewer template with variables', async function renders() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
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

    it('contains autonomous-mode directives prohibiting interactive behavior', async function autonomousMode() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, null);
      const rendered = await workflow.render({
        name: 'megatron-0',
        repo: 'owner/repo',
        faction: 'decepticon',
        provider: 'anthropic'
      });

      const lower = rendered.toLowerCase();

      assert.ok(lower.includes('autonomous'),
        'prompt must declare the agent runs autonomously');
      assert.ok(lower.includes('never ask') || lower.includes('do not ask'),
        'prompt must prohibit asking clarifying questions');
      assert.ok(lower.includes('headless') || lower.includes('non-interactive') || lower.includes('no human'),
        'prompt must explain there is no human to respond');
      assert.ok(lower.includes('default') || lower.includes('best judgment'),
        'prompt must instruct the agent to use defaults or best judgment');
    });

    it('includes strict test gate and AI-slop blocking rules', async function strictQualityGate() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new ReviewWorkflow(orch, null);
      const rendered = await workflow.render({
        name: 'megatron-0',
        repo: 'owner/repo',
        faction: 'decepticon',
        provider: 'anthropic'
      });
      const lower = rendered.toLowerCase();

      assert.ok(lower.includes('bug fix without a regression test'),
        'reviewer prompt must block bug fixes without regression tests');
      assert.ok(lower.includes('feature change without comprehensive tests'),
        'reviewer prompt must block features without comprehensive tests');
      assert.ok(lower.includes('ai-slop'),
        'reviewer prompt must define AI-slop as a blocking signal');
      assert.ok(lower.includes('try/catch'),
        'reviewer prompt must call out abnormal defensive wrappers');
      assert.ok(lower.includes('type-safety'),
        'reviewer prompt must call out type-safety bypasses such as any casts');
      assert.ok(lower.includes('request_changes'),
        'reviewer prompt must require REQUEST_CHANGES for hard blockers');
    });
  });
});
