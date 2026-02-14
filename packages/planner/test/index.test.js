/**
 * PlannerWorkflow tests — planning dispatch, review, and promotion.
 *
 * Uses real BackendRegistry.discover() and creates real agent instances.
 * Tests needing GitHub or backends skip when not available.
 *
 * IMPORTANT: Sequential execution required — see orchestrator test header.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PlannerWorkflow } from '../src/index.js';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import {
  createHub, createAgent, skipWithoutBackends,
  resetTestSession, killTestSession, skipWithoutToken, TEST_REPO
} from 'loreli/test-utils';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('PlannerWorkflow', { concurrency: 1 }, function plannerSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;

  after(async function suiteTeardown() {
    await killTestSession();
  });

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-planner-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  // ── Workflow Contract ─────────────────────────────────

  describe('Workflow contract', function contractSuite() {
    it('has static role set to planner', function hasRole() {
      assert.equal(PlannerWorkflow.role, 'planner');
    });

    it('has static template pointing to planner.md', function hasTemplate() {
      assert.ok(PlannerWorkflow.template.endsWith('planner.md'));
    });

    it('agents() filters to planner agents only', async function filtersAgents(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(action);
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, null);
      const planners = workflow.agents();
      assert.equal(planners.length, 1);
      assert.equal(planners[0].role, 'planner');

      await orch.kill(action.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('reactor returns promote handler', function reactorHasPromote() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new PlannerWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.promote, 'should have a promote handler');
      assert.equal(typeof handlers.promote, 'function');
    });
  });

  // ── Plan ────────────────────────────────────────────────

  describe('#plan', function planSuite() {
    it('throws when no planner agents', async function planNoAgents(t) {
      if (skipWithoutToken(t)) return;

      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      await assert.rejects(() => workflow.plan(TEST_REPO, 'test'), { message: /No planner/ });
    });

    it('dispatches to planner agents', async function planDispatches(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const agent = await createAgent(backends, registry, 'planner', 'anthropic');
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await orch.spawn(agent);
      const workflow = new PlannerWorkflow(orch, hub);
      const result = await workflow.plan(TEST_REPO, 'Build auth');
      assert.ok(result.planners.includes(agent.identity.name));
      assert.ok(result.boardId);

      await orch.kill(agent.identity.name);
    });
  });

  // ── Plan Review ───────────────────────────────────────

  describe('#review', function reviewSuite() {
    it('returns null reviewer when no reviewer agents and no planner context', async function noReviewer() {
      const orch = new Orchestrator({
        hub: { drafts: async () => [] }, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, { drafts: async () => [] });
      const result = await workflow.review('owner/repo', 'board-123');
      assert.equal(result.reviewer, null);
      assert.equal(result.drafts, 0);
    });

    it('dispatches to reviewer when available', async function dispatchesToReviewer(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        drafts: async () => [
          { title: 'Draft 1', body: 'Build auth' },
          { title: 'Draft 2', body: 'Add tests' }
        ]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(agent);

      const workflow = new PlannerWorkflow(orch, hub);
      const result = await workflow.review('owner/repo', 'board-123');
      assert.equal(result.reviewer, agent.identity.name);
      assert.equal(result.drafts, 2);

      await orch.kill(agent.identity.name);
    });

    it('returns 0 drafts when board is empty', async function emptyBoard(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = { drafts: async () => [] };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(agent);

      const workflow = new PlannerWorkflow(orch, hub);
      const result = await workflow.review('owner/repo', 'board-123');
      assert.equal(result.reviewer, agent.identity.name);
      assert.equal(result.drafts, 0);

      await orch.kill(agent.identity.name);
    });
  });

  // ── Promote ────────────────────────────────────────────

  describe('#promote', function promoteSuite() {
    it('returns empty when no boardId', async function noBoard() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, null);
      const result = await workflow.promote('owner/repo');
      assert.deepEqual(result, []);
    });

    it('returns empty when no planner or no reviewer', async function noDualSignoff(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        drafts: async () => [{ id: '1', title: 'Draft' }]
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      // Only a planner, no reviewer — dual sign-off requires both
      const agent = await createAgent(backends, registry, 'planner', 'openai');
      await orch.spawn(agent);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.boardId = 'board-123';
      const result = await workflow.promote('owner/repo');
      assert.deepEqual(result, []);

      await orch.kill(agent.identity.name);
    });

    it('returns empty when planner and reviewer are same provider', async function sameProvider(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        drafts: async () => [{ id: '1', title: 'Draft' }]
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const planner = await createAgent(backends, registry, 'planner', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      await orch.spawn(planner);
      await orch.spawn(reviewer);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.boardId = 'board-123';
      const result = await workflow.promote('owner/repo');
      assert.deepEqual(result, []);

      await orch.kill(planner.identity.name);
      await orch.kill(reviewer.identity.name);
    });
  });

  // ── Render ────────────────────────────────────────────

  describe('#render', function renderSuite() {
    it('renders planner template with variables', async function renders() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, null);
      const result = await workflow.render({
        name: 'optimus-0',
        repo: 'owner/repo',
        faction: 'autobot',
        provider: 'anthropic',
        objective: 'Build auth'
      });

      assert.ok(result.includes('optimus-0'));
      assert.ok(result.includes('Build auth'));
      assert.ok(result.includes('planning agent'));
    });
  });
});
