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

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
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

      // Signoff comment must appear BEFORE merge in the timeline
      const signoffIdx = timeline.findIndex(function isSignoff(e) { return e.startsWith('comment:') && e.includes('Approved by'); });
      const mergeIdx = timeline.indexOf('merge');
      assert.ok(signoffIdx >= 0, 'signoff comment should be posted');
      assert.ok(mergeIdx >= 0, 'merge should happen');
      assert.ok(signoffIdx < mergeIdx, 'signoff comment must come before merge');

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
