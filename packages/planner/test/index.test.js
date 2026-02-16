/**
 * PlannerWorkflow tests — planning dispatch, review, revise, and promotion.
 *
 * Uses real BackendRegistry.discover() and creates real agent instances.
 * Tests needing GitHub or backends skip when not available.
 *
 * IMPORTANT: Sequential execution required — see orchestrator test header.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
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

    it('planner prompt instructs use of plan tool, not gh CLI', async function promptUsesPlanTool() {
      const template = await readFile(PlannerWorkflow.template, 'utf8');

      // Must NOT tell agents to use raw GitHub CLI/API for creating discussions or labels
      assert.ok(
        !template.includes('GitHub CLI'),
        'prompt must not instruct use of GitHub CLI — agents must use MCP tools'
      );
      assert.ok(
        !template.includes('gh api'),
        'prompt must not reference gh api — agents must use MCP tools'
      );

      // Must instruct agents to use the plan tool (consolidated from propose)
      assert.ok(
        template.includes('plan'),
        'prompt must instruct agents to use the plan MCP tool for creating discussions'
      );
      assert.ok(
        template.includes('action: `create`'),
        'prompt must reference plan action=create for new discussions'
      );
      assert.ok(
        template.includes('action: `revise`'),
        'prompt must reference plan action=revise for revisions'
      );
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

    it('reactor returns revise, review, and promote handlers', function reactorHandlers() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new PlannerWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.revise, 'should have a revise handler');
      assert.ok(handlers.review, 'should have a review handler');
      assert.ok(handlers.promote, 'should have a promote handler');
      assert.equal(typeof handlers.revise, 'function');
      assert.equal(typeof handlers.review, 'function');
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
      assert.ok(result.categoryId);

      await orch.kill(agent.identity.name);
    });
  });

  // ── Review ───────────────────────────────────────────

  describe('#review', function reviewSuite() {
    it('returns null reviewer when no discussions need review', async function noDiscussions() {
      const hub = {
        discussions: async () => []
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      const result = await workflow.review('owner/repo');
      assert.equal(result.reviewer, null);
      assert.equal(result.discussions, 0);
    });

    it('returns empty when categoryId is not set', async function noCategory() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, null);
      const result = await workflow.review('owner/repo');
      assert.equal(result.reviewer, null);
      assert.equal(result.discussions, 0);
    });

    it('dispatches exactly one discussion per reviewer per tick', async function onePerTick(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        discussions: async () => [
          { number: 1, closed: false, labels: [] },
          { number: 2, closed: false, labels: [] },
          { number: 3, closed: false, labels: [] }
        ],
        discussion: async (repo, num) => ({
          id: `D_${num}`, number: num, title: `Discussion ${num}`,
          body: 'Test body', comments: []
        })
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(reviewer);
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // One-shot agents can only handle one prompt at a time.
      // Dispatching multiple discussions calls send() for each, but
      // Codex's send() kills the previous pane, so only the last
      // prompt is actually processed. The fix: dispatch one per tick.
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1,
        'should dispatch exactly 1 discussion per tick to avoid overwriting prompts');

      // Second tick dispatches the next discussion
      const second = await workflow.review('owner/repo');
      assert.equal(second.discussions, 1, 'second tick dispatches next discussion');

      // Third tick dispatches the third
      const third = await workflow.review('owner/repo');
      assert.equal(third.discussions, 1, 'third tick dispatches third discussion');

      // No more to dispatch
      const fourth = await workflow.review('owner/repo');
      assert.equal(fourth.discussions, 0, 'nothing left to dispatch');

      await orch.kill(reviewer.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('clears stale in-flight entries when reviewer dies without reviewing all discussions', async function clearsStaleInflight(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        discussions: async () => [
          { number: 10, closed: false, labels: [] },
          { number: 11, closed: false, labels: [] }
        ],
        discussion: async (repo, num) => ({
          id: `D_${num}`, number: num, title: `Discussion ${num}`,
          body: 'Test body', comments: []
        })
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(reviewer);
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // First call dispatches one discussion (one-per-tick limit)
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1, 'first tick dispatches 1 discussion');

      // Second tick dispatches the second
      const second = await workflow.review('owner/repo');
      assert.equal(second.discussions, 1, 'second tick dispatches 1 discussion');

      // Simulate reviewer dying without reviewing both discussions.
      // This happens when oneshot agents handle only some dispatched work.
      await orch.kill(reviewer.identity.name);

      // With no active reviewer, stale in-flight entries must be cleared
      // so discussions can be re-dispatched to a new reviewer.
      const third = await workflow.review('owner/repo');
      assert.equal(third.discussions, 1,
        'after reviewer dies, stale in-flight entries should be cleared and next discussion re-dispatched');

      // Cleanup the newly spawned reviewer
      const agents = [...orch.agents.values()];
      for (const a of agents) await orch.kill(a.identity.name);
    });
  });

  // ── Revise ────────────────────────────────────────────

  describe('#revise', function reviseSuite() {
    it('returns empty when categoryId is not set', async function noCategory() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, null);
      const result = await workflow.revise('owner/repo');
      assert.deepEqual(result, []);
    });

    it('returns empty when no discussions have changes-requested', async function noChanges() {
      const hub = {
        discussions: async () => [
          { id: 'd1', number: 1, title: 'Plan', body: 'x', labels: [], closed: false }
        ]
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      const result = await workflow.revise('owner/repo');
      assert.deepEqual(result, []);
    });

    it('auto-approves discussion after maxRounds of changes-requested', async function autoApproves(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let appliedLabels = [];
      let removedLabels = [];

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 42, title: 'Stuck plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 42, title: 'Stuck plan', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [
            { id: 'c1', body: 'Changes requested', author: 'rev', created: '2026-01-01' },
            { id: 'c2', body: 'Revised', author: 'plan', created: '2026-01-01' },
            { id: 'c3', body: 'Changes requested again', author: 'rev', created: '2026-01-01' },
            { id: 'c4', body: 'Revised again', author: 'plan', created: '2026-01-01' },
            { id: 'c5', body: 'Changes requested yet again', author: 'rev', created: '2026-01-01' }
          ]
        }),
        applyDiscussionLabels: async (repo, id, labels) => { appliedLabels = labels; },
        removeDiscussionLabels: async (repo, id, labels) => { removedLabels = labels; },
        discussionComment: async () => ({})
      };

      const config = new Config();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // Simulate 3 prior revision rounds
      workflow._revisionRounds.set(42, 3);

      const result = await workflow.revise('owner/repo');

      // After maxRounds (default 3), revise() should auto-approve
      // instead of dispatching the planner for yet another revision.
      assert.ok(appliedLabels.includes('loreli:approved'),
        'should auto-approve after maxRounds — loreli:approved label must be applied');
      assert.ok(removedLabels.includes('loreli:changes-requested'),
        'should remove changes-requested label when auto-approving');

      // Should NOT have dispatched the planner for revision
      assert.deepEqual(result, [],
        'should return empty — no revision dispatched, discussion was escalated to approved');

      await orch.kill(planner.identity.name);
    });
  });

  // ── Promote ────────────────────────────────────────────

  describe('#promote', function promoteSuite() {
    it('returns empty when no categoryId', async function noCategory() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, null);
      const result = await workflow.promote('owner/repo');
      assert.deepEqual(result, []);
    });

    it('returns empty when no discussions are approved', async function noApproved() {
      const hub = {
        discussions: async () => [
          { id: 'd1', number: 1, title: 'Plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ]
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      const result = await workflow.promote('owner/repo');
      assert.deepEqual(result, []);
    });

    it('shuts down planner agents when all discussions are resolved', async function shutdownAfterPromote(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const identity = registry.acquire('transformers', 'anthropic');

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 1, title: 'Plan', body: 'x', labels: ['loreli:approved'], closed: false }
        ],
        as() {
          return {
            open: async (repo, opts) => ({ number: 42, title: opts.title ?? 'Plan' }),
            discussionComment: async () => ({})
          };
        },
        closeDiscussion: async () => {}
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      // Spawn a real planner agent
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(planner);
      assert.equal(orch.agents.size, 1, 'planner should be registered');

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.promote('owner/repo');

      // After promotion of the ONLY discussion, planners should shut down
      const remaining = [...orch.agents.values()]
        .filter(function isPlanner(a) { return a.role === 'planner'; });
      assert.equal(remaining.length, 0,
        'planner agents should be shut down when all discussions are resolved');
    });

    it('keeps planners alive when unresolved discussions remain', async function keepsPlannerAlive(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const identity = registry.acquire('transformers', 'anthropic');

      // Two discussions: one approved, one still needs revision
      const hub = {
        discussions: async () => [
          { id: 'd1', number: 1, title: 'Plan A', body: 'x', labels: ['loreli:approved'], closed: false },
          { id: 'd2', number: 2, title: 'Plan B', body: 'y', labels: ['loreli:changes-requested'], closed: false }
        ],
        as() {
          return {
            open: async (repo, opts) => ({ number: 42, title: opts.title ?? 'Plan' }),
            discussionComment: async () => ({})
          };
        },
        closeDiscussion: async () => {}
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.promote('owner/repo');

      // Planner must stay alive — discussion #2 still needs revision
      const remaining = [...orch.agents.values()]
        .filter(function isPlanner(a) { return a.role === 'planner'; });
      assert.equal(remaining.length, 1,
        'planner must stay alive when unresolved discussions remain');

      await orch.kill(planner.identity.name);
    });

    it('strips existing signature from discussion body before creating issue', async function noDoubleSignature() {
      const identity = registry.acquire('transformers', 'anthropic');
      const stamped = `## Plan\n\nDo the thing.${identity.signature('planner')}`;

      let captured;
      const hub = {
        discussions: async () => [
          { id: 'd1', number: 1, title: 'Plan', body: stamped, labels: ['loreli:approved'], closed: false }
        ],
        as() {
          return {
            open: async (repo, opts) => {
              captured = opts.body;
              return { number: 42, title: opts.title ?? 'Plan' };
            },
            discussionComment: async () => ({})
          };
        },
        closeDiscussion: async () => {}
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.clientIdentity = identity;

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.promote('owner/repo');

      // The body passed to open() must not contain any signature — open()
      // adds its own stamp, so a pre-existing one would produce a double.
      assert.ok(captured, 'open() should have been called');
      assert.ok(
        !captured.includes('| Agent | Model | Provider | Faction | Role | Version |'),
        `promoted body should not contain a signature, got:\n${captured}`
      );
      assert.ok(captured.includes('## Plan'), 'original content must be preserved');
      assert.ok(captured.includes('Do the thing.'), 'original content must be preserved');
    });
  });

  // ── Render ────────────────────────────────────────────

  describe('#render', function renderSuite() {
    it('renders planner template with plan variables', async function rendersInitial() {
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
        objective: 'Build auth',
        plan: true
      });

      assert.ok(result.includes('optimus-0'));
      assert.ok(result.includes('Build auth'));
      assert.ok(result.includes('planning agent'));
    });

    it('renders planner template with revise variables', async function rendersRevision() {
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
        revise: {
          number: 5,
          title: 'Test Plan',
          body: 'Plan body',
          comments: [{ author: 'reviewer', body: 'Needs more detail' }]
        }
      });

      assert.ok(result.includes('optimus-0'));
      assert.ok(result.includes('Revision Required'));
      assert.ok(result.includes('Test Plan'));
      assert.ok(result.includes('Needs more detail'));
    });
  });
});
