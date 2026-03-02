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
import { Registry, side } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import { mark } from 'loreli/marker';
import {
  createHub, createAgent, skipWithoutBackends,
  resetTestSession, killTestSession, skipWithoutToken, TEST_REPO
} from 'loreli/test-utils';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Enhance a hub stub with discussion comment tracking for optimistic
 * review-claim tests. Posts via as().discussionComment() are stored
 * keyed by discussion node ID; discussion() returns base data plus
 * posted comments so claimFirstDiscussion verification succeeds.
 *
 * @param {object} base - Base hub stub with discussions(), discussion(), etc.
 * @returns {object} Enhanced hub stub with as().discussionComment() support.
 */
function discussionClaimAware(base) {
  const posted = new Map();
  return {
    ...base,
    discussion: async function discussion(repo, number) {
      const full = typeof base.discussion === 'function'
        ? await base.discussion(repo, number)
        : { id: `D_${number}`, number, title: 'Test', body: '', labels: [], closed: false };
      const comments = full.comments ?? [];
      const discId = full.id ?? `D_${number}`;
      const posts = posted.get(discId) ?? [];
      return {
        ...full,
        comments: [...comments, ...posts]
      };
    },
    as: function as(identity, role) {
      const baseScoped = typeof base.as === 'function' ? base.as(identity, role) : {};
      return {
        ...baseScoped,
        discussionComment: async function discussionComment(discId, body) {
          if (!posted.has(discId)) posted.set(discId, []);
          posted.get(discId).push({ id: `c-${posted.get(discId).length}`, body, author: 'test' });
        }
      };
    }
  };
}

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

    it('planner prompt includes research phase before decomposition', async function promptIncludesResearch() {
      const template = await readFile(PlannerWorkflow.template, 'utf8');

      assert.ok(template.includes('### Research'),
        'prompt must include a Research section');
      assert.ok(template.includes('AGENTS.md'),
        'research must instruct reading AGENTS.md');
      assert.ok(template.includes('imports and dependencies'),
        'research must instruct tracing imports and dependencies');
      assert.ok(template.includes('test directory'),
        'research must instruct locating test directories');
      assert.ok(template.includes('similar features or patterns'),
        'research must instruct looking for existing patterns');

      const researchIdx = template.indexOf('### Research');
      const decompIdx = template.indexOf('### Decomposition');
      assert.ok(researchIdx < decompIdx,
        'Research section must come before Decomposition');
    });

    it('planner prompt output format includes Affected Files and Existing Patterns', async function promptHasAffectedFiles() {
      const template = await readFile(PlannerWorkflow.template, 'utf8');

      assert.ok(template.includes('**Affected Files**'),
        'output format must include Affected Files section');
      assert.ok(template.includes('**Existing Patterns**'),
        'output format must include Existing Patterns section');
    });

    it('planner prompt enforces TDD in Discussion Format', async function promptEnforcesTdd() {
      const template = await readFile(PlannerWorkflow.template, 'utf8');

      assert.ok(
        template.includes('Testing Strategy'),
        'Discussion Format must include a Testing Strategy section'
      );
      assert.ok(
        template.includes('test-driven') || template.includes('TDD') || template.includes('tests first'),
        'Testing Strategy must reference test-driven development'
      );
      assert.ok(
        template.includes('before implementation') || template.includes('tests first'),
        'Testing Strategy must emphasize tests come before implementation'
      );
      assert.ok(
        template.includes('regression test') && template.includes('comprehensive'),
        'Testing Strategy must specify bugfix regression coverage and feature coverage expectations'
      );
    });

    it('plan-reviewer prompt includes Testing Strategy in review criteria', async function reviewerChecksTdd() {
      const reviewer = await readFile(
        resolve(__dirname, '..', 'prompts', 'plan-reviewer.md'), 'utf8'
      );

      assert.ok(
        reviewer.includes('Testing Strategy'),
        'reviewer criteria must include Testing Strategy evaluation'
      );
      assert.ok(
        reviewer.includes('TDD') || reviewer.includes('test-driven') || reviewer.includes('tests first'),
        'reviewer must check for TDD compliance in plans'
      );
      assert.ok(
        reviewer.includes('regression-test coverage') && reviewer.includes('comprehensive'),
        'reviewer must enforce specific bugfix and feature testing expectations'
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

    it('reactor returns unblock, revise, review, promote, and link handlers', function reactorHandlers() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new PlannerWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.unblock, 'should have an unblock handler');
      assert.ok(handlers.revise, 'should have a revise handler');
      assert.ok(handlers.review, 'should have a review handler');
      assert.ok(handlers.promote, 'should have a promote handler');
      assert.ok(handlers.link, 'should have a link handler');
      assert.equal(typeof handlers.unblock, 'function');
      assert.equal(typeof handlers.revise, 'function');
      assert.equal(typeof handlers.review, 'function');
      assert.equal(typeof handlers.promote, 'function');
      assert.equal(typeof handlers.link, 'function');

      // Verify ordering: unblock must come before revise, link must come after promote
      const keys = Object.keys(handlers);
      assert.ok(keys.indexOf('unblock') < keys.indexOf('revise'),
        'unblock must precede revise in reactor order');
      assert.ok(keys.indexOf('promote') < keys.indexOf('link'),
        'promote must precede link in reactor order');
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

    it('archives stale open planner discussions before dispatching new objective', async function archivesStale() {
      const calls = [];
      const hub = {
        category: async function category() {
          return { id: 'cat-1', repositoryId: 'repo-1' };
        },
        discussions: async function discussions() {
          return [
            {
              id: 'd-stale',
              number: 1,
              closed: false,
              labels: ['loreli', 'loreli:planner']
            },
            {
              id: 'd-active',
              number: 2,
              closed: false,
              labels: ['loreli', 'loreli:planner', 'loreli:changes-requested']
            },
            {
              id: 'd-commented',
              number: 3,
              closed: false,
              labels: ['loreli', 'loreli:planner']
            },
            {
              id: 'd-human',
              number: 4,
              closed: false,
              labels: ['loreli']
            }
          ];
        },
        discussion: async function discussion(repo, number) {
          if (number === 1) return { id: 'd-stale', number: 1, comments: [] };
          if (number === 3) return { id: 'd-commented', number: 3, comments: [{ id: 'c1', body: 'in progress' }] };
          return { id: `d-${number}`, number, comments: [] };
        },
        applyDiscussionLabels: async function applyDiscussionLabels(repo, id, labels) {
          calls.push(['label', id, labels]);
        },
        closeDiscussion: async function closeDiscussion(id) {
          calls.push(['close', id]);
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.agents.set('planner-0', {
        role: 'planner',
        identity: {
          name: 'planner-0',
          faction: 'autobots',
          provider: 'openai',
          model: 'gpt-5.1-codex',
          labels: function labels() { return ['loreli']; }
        }
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.dispatch = async function dispatch() {};

      await workflow.plan('owner/repo', 'Build auth');

      assert.deepEqual(calls, [
        ['label', 'd-stale', ['loreli:abandoned']],
        ['close', 'd-stale']
      ]);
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

    it('dispatches review prompt using workflows.reviewer.prompt for cross-role render', async function reviewUsesReviewerPrompt(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({
        workflows: {
          planner: { prompt: 'planner-rules.md' },
          reviewer: { prompt: 'reviewer-rules.md' }
        }
      });
      const readPaths = [];

      const hub = discussionClaimAware({
        discussions: async function discussions() {
          return [{ number: 1, closed: false, labels: [] }];
        },
        discussion: async function discussion() {
          return { id: 'D_1', number: 1, title: 'Discussion 1', body: 'Body', comments: [] };
        },
        read: async function read(repo, path) {
          readPaths.push(path);
          if (path === 'planner-rules.md') return { content: 'Planner-only custom prompt.' };
          if (path === 'reviewer-rules.md') return { content: 'Reviewer-only custom prompt.' };
          return null;
        }
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      orch.repo = 'owner/repo';

      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(reviewer);
      await orch.spawn(planner);

      const sent = [];
      reviewer.send = async function send(prompt) { sent.push(prompt); };

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      const result = await workflow.review('owner/repo');
      assert.equal(result.discussions, 1, 'review should dispatch one discussion');
      assert.equal(sent.length, 1, 'review should send one prompt');
      assert.ok(readPaths.includes('reviewer-rules.md'),
        'cross-role plan review must resolve workflows.reviewer.prompt');
      assert.ok(!readPaths.includes('planner-rules.md'),
        'cross-role plan review must not resolve workflows.planner.prompt');

      await orch.kill(reviewer.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('dispatches exactly one discussion per reviewer per tick', async function onePerTick(t) {
      if (await skipWithoutBackends(t, backends)) return;

      // Simulate labels progressing as the reviewer finishes each discussion.
      // review() locks the reviewer to one discussion until it's resolved
      // (the commitment lock prevents ping-pong). Labels must change between
      // ticks so the lock releases and the next discussion becomes eligible.
      const labels = { 1: [], 2: [], 3: [] };

      const hub = discussionClaimAware({
        discussions: async () => [
          { number: 1, closed: false, labels: labels[1] },
          { number: 2, closed: false, labels: labels[2] },
          { number: 3, closed: false, labels: labels[3] }
        ],
        discussion: async (repo, num) => ({
          id: `D_${num}`, number: num, title: `Discussion ${num}`,
          body: 'Test body', comments: []
        })
      });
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

      // Dispatch one discussion per tick to avoid overwriting prompts.
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1,
        'should dispatch exactly 1 discussion per tick to avoid overwriting prompts');

      // Simulate reviewer completing discussion #1 — label marks resolution
      labels[1] = ['loreli:approved'];

      // Second tick: commitment lock releases (#1 approved) → dispatches #2
      const second = await workflow.review('owner/repo');
      assert.equal(second.discussions, 1, 'second tick dispatches next discussion');

      // Simulate reviewer completing discussion #2
      labels[2] = ['loreli:approved'];

      // Third tick dispatches the third
      const third = await workflow.review('owner/repo');
      assert.equal(third.discussions, 1, 'third tick dispatches third discussion');

      // Simulate reviewer completing discussion #3
      labels[3] = ['loreli:approved'];

      // No more to dispatch
      const fourth = await workflow.review('owner/repo');
      assert.equal(fourth.discussions, 0, 'nothing left to dispatch');

      await orch.kill(reviewer.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('re-dispatches review after revision when original reviewer died', async function redispatchAfterDeath(t) {
      if (await skipWithoutBackends(t, backends)) return;

      // Reproduce the E2E bug: reviewer dispatched → dies → planner
      // revises (removes changes-requested label) → new reviewer must
      // be dispatched, not stuck in an infinite claim race loop.
      const labels = { 1: [] };
      const hub = discussionClaimAware({
        discussions: async () => [
          { number: 1, closed: false, labels: labels[1] }
        ],
        discussion: async (repo, num) => ({
          id: 'D_1', number: num, title: 'Discussion 1',
          body: 'Test body', comments: []
        })
      });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const reviewer1 = await createAgent(backends, registry, 'reviewer', 'openai');
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(reviewer1);
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // Tick 1: dispatch reviewer for discussion #1
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1, 'first review dispatches');

      // Reviewer posts changes-requested
      labels[1] = ['loreli:changes-requested'];

      // Tick 2: in-revision — returns early
      const inRevision = await workflow.review('owner/repo');
      assert.equal(inRevision.discussions, 0, 'waits during revision');

      // Reviewer dies (remove from orchestrator)
      await orch.kill(reviewer1.identity.name);

      // Planner revises — removes changes-requested label
      labels[1] = [];

      // Spawn a new reviewer for re-dispatch
      const reviewer2 = await createAgent(backends, registry, 'reviewer', 'openai');
      await orch.spawn(reviewer2);

      // Tick 3: must re-dispatch, NOT loop on stale claim
      const redispatch = await workflow.review('owner/repo');
      assert.equal(redispatch.discussions, 1,
        'must re-dispatch review after revision when original reviewer died — not stuck on stale claim');
      assert.ok(redispatch.reviewer,
        'a new reviewer should be assigned');

      await orch.kill(reviewer2.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('selects tiebreaker-reviewer template when rounds >= maxRounds', async function selectsTiebreakerTemplate(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let renderedPrompt = '';

      const hub = discussionClaimAware({
        discussions: async () => [
          { number: 42, closed: false, labels: [] }
        ],
        discussion: async () => ({
          id: 'D_42', number: 42, title: 'Tiebreaker plan',
          body: 'Plan content', comments: []
        })
      });
      const config = new Config();
      config.merge({ watch: { maxRounds: 3 } });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(reviewer);
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // Simulate maxRounds reached — next review should use tiebreaker template
      workflow._revisionRounds.set(42, 3);

      // Capture the prompt sent to the reviewer
      const originalSend = reviewer.send.bind(reviewer);
      reviewer.send = async function captureSend(prompt) {
        renderedPrompt = prompt;
        return originalSend(prompt);
      };

      await workflow.review('owner/repo');

      // Tiebreaker template should contain pragmatic approval guidance
      assert.ok(renderedPrompt.includes('directionally correct') || renderedPrompt.includes('tiebreaker') || renderedPrompt.includes('pragmatic'),
        'tiebreaker review prompt should include pragmatic evaluation guidance');
      assert.ok(!renderedPrompt.includes('Correctness') && !renderedPrompt.includes('SQL injection'),
        'tiebreaker review prompt should NOT contain PR-specific code quality criteria');

      await orch.kill(reviewer.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('does not ping-pong reviewer between discussions — stays committed until resolution', async function noReviewPingPong(t) {
      if (await skipWithoutBackends(t, backends)) return;

      // Mutable discussion state — simulates label changes across ticks
      let discussions = [
        { number: 10, closed: false, labels: [] },
        { number: 11, closed: false, labels: [] }
      ];

      const hub = discussionClaimAware({
        discussions: async () => discussions,
        discussion: async (repo, num) => ({
          id: `D_${num}`, number: num, title: `Discussion ${num}`,
          body: 'Test body', comments: []
        })
      });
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

      // Tick 1: review() dispatches for #10
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1, 'first tick should dispatch 1 discussion');
      assert.ok(workflow._inflight.has(10), '#10 should be in-flight');

      // Simulate reviewer completing: #10 gets changes-requested
      discussions[0] = { number: 10, closed: false, labels: ['loreli:changes-requested'] };

      // Tick 2: revise() processes #10, then review() runs
      await workflow.revise('owner/repo');
      const second = await workflow.review('owner/repo');

      // Reviewer must NOT be dispatched for #11 — it should stay
      // committed to #10's review/revision cycle.
      assert.equal(second.discussions, 0,
        'reviewer must NOT be dispatched for a different discussion while committed to #10');

      // Simulate planner revision: #10 loses changes-requested label
      discussions[0] = { number: 10, closed: false, labels: [] };

      // Tick 3: review() should re-dispatch for #10 (same discussion, re-review)
      const third = await workflow.review('owner/repo');
      assert.equal(third.discussions, 1, 'third tick should dispatch for re-review of #10');

      // Simulate reviewer approving: #10 gets loreli:approved
      discussions[0] = { number: 10, closed: false, labels: ['loreli:approved'] };

      // Tick 4: review() should now dispatch for #11 (committed discussion resolved)
      const fourth = await workflow.review('owner/repo');
      assert.equal(fourth.discussions, 1, 'fourth tick should dispatch for #11 — #10 resolved');
      assert.ok(workflow._inflight.has(11), '#11 should now be in-flight');

      await orch.kill(reviewer.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('clears stale in-flight entries when reviewer dies without reviewing all discussions', async function clearsStaleInflight(t) {
      if (await skipWithoutBackends(t, backends)) return;

      // Mutable labels — simulates the reviewer completing discussion #10
      // before moving to #11. The commitment lock requires the reviewer's
      // current discussion to be resolved before dispatching the next one.
      const labels = { 10: [], 11: [] };

      const hub = discussionClaimAware({
        discussions: async () => [
          { number: 10, closed: false, labels: labels[10] },
          { number: 11, closed: false, labels: labels[11] }
        ],
        discussion: async (repo, num) => ({
          id: `D_${num}`, number: num, title: `Discussion ${num}`,
          body: 'Test body', comments: []
        })
      });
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

      // First call dispatches #10 (one-per-tick, reviewer locked to #10)
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1, 'first tick dispatches 1 discussion');

      // Simulate reviewer completing #10 → commitment lock releases
      labels[10] = ['loreli:approved'];

      // Second tick: #10 resolved → dispatches #11
      const second = await workflow.review('owner/repo');
      assert.equal(second.discussions, 1, 'second tick dispatches 1 discussion');

      // Simulate reviewer dying without finishing #11.
      await orch.kill(reviewer.identity.name);

      // With no active reviewer, stale in-flight entries must be cleared
      // so discussions can be re-dispatched to a new reviewer.
      // Reset #11 labels so it's eligible for re-dispatch
      labels[11] = [];

      const third = await workflow.review('owner/repo');
      assert.equal(third.discussions, 1,
        'after reviewer dies, stale in-flight entries should be cleared and next discussion re-dispatched');

      // Cleanup the newly spawned reviewer
      const agents = [...orch.agents.values()];
      for (const a of agents) await orch.kill(a.identity.name);
    });

    it('does not re-dispatch when reviewer is in working state', async function noRedispatchWhileWorking(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = discussionClaimAware({
        discussions: async () => [
          { number: 20, closed: false, labels: [] }
        ],
        discussion: async () => ({
          id: 'D_20', number: 20, title: 'Test',
          body: 'Plan', comments: []
        })
      });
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

      // Tick 1: dispatches reviewer for #20
      const first = await workflow.review('owner/repo');
      assert.equal(first.discussions, 1, 'first tick dispatches');
      assert.ok(workflow._inflight.has(20), '#20 in-flight');

      // After dispatch, reviewer transitions to 'working' (send() triggers this)
      assert.equal(reviewer.state, 'working', 'reviewer should be in working state after send()');

      // Tick 2: reviewer is still working — must NOT clear in-flight or re-dispatch
      const second = await workflow.review('owner/repo');
      assert.equal(second.discussions, 0,
        'must not re-dispatch while reviewer is in working state');
      assert.ok(workflow._inflight.has(20),
        'in-flight entry must not be cleared for a working reviewer');

      await orch.kill(reviewer.identity.name);
      await orch.kill(planner.identity.name);
    });

    it('selects adversarial reviewer when planner is dead by reading agent stamp from discussion body', async function adversarialFallback(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const plannerProvider = 'anthropic';
      const agentStamp = mark('agent', { name: 'dead-planner', role: 'planner', provider: plannerProvider });
      const discussionBody = `Plan content\n${agentStamp}`;

      const hub = discussionClaimAware({
        discussions: async () => [
          { number: 42, closed: false, labels: [] }
        ],
        discussion: async () => ({
          id: 'D_42', number: 42, title: 'Test Plan',
          body: discussionBody, comments: []
        })
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      // Register two reviewers from opposite sides but NO planner.
      // Yin-side reviewer registered first so it's reviewers[0] — the
      // fallback path in the current code would pick it (same side = bug).
      const yinReviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');
      const yangReviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      await orch.spawn(yinReviewer);
      await orch.spawn(yangReviewer);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      const result = await workflow.review('owner/repo');
      assert.equal(result.discussions, 1, 'should dispatch for the discussion');

      const dispatched = orch.agents.get(result.reviewer);
      assert.ok(dispatched, 'dispatched reviewer should be in agents map');

      const dispatchedSide = side(dispatched.identity.provider);
      const plannerSide = side(plannerProvider);
      assert.notEqual(dispatchedSide, plannerSide,
        `dispatched reviewer (${dispatched.identity.provider}, ${dispatchedSide}) must oppose planner (${plannerProvider}, ${plannerSide})`);

      for (const a of orch.agents.values()) await orch.kill(a.identity.name);
    });

    it('falls back to same-side reviewer enlistment in single-side environments', async function singleSideReviewerFallback() {
      const hub = discussionClaimAware({
        discussions: async function discussions() {
          return [{ number: 9, closed: false, labels: [] }];
        },
        discussion: async function discussion() {
          return { id: 'D_9', number: 9, title: 'Single-side plan', body: 'Body', comments: [] };
        }
      });

      const localBackends = new BackendRegistry();
      localBackends.backends.set('codex', { cls: null, provider: 'openai', binary: 'codex' });
      localBackends.discovered.set('codex', { name: 'codex', provider: 'openai', binary: 'codex' });
      localBackends.discover = async function noop() {};

      const orch = new Orchestrator({
        hub,
        identityRegistry: registry,
        backendRegistry: localBackends,
        storage
      });

      const planner = {
        identity: {
          name: 'planner-0',
          provider: 'openai',
          faction: 'autobots',
          model: 'gpt-5.1-codex',
          labels: function labels() { return ['loreli']; }
        },
        role: 'planner',
        state: 'working'
      };
      orch.agents.set(planner.identity.name, planner);

      const sent = [];
      const enlisted = [];
      orch.enlist = async function fakeEnlist(provider, role) {
        enlisted.push({ provider, role });
        const reviewer = {
          identity: {
            name: 'reviewer-0',
            provider,
            faction: 'autobots',
            model: 'gpt-5.1-codex',
            labels: function labels() { return ['loreli']; }
          },
          role,
          state: 'spawned',
          async send(prompt) { sent.push(prompt); }
        };
        orch.agents.set(reviewer.identity.name, reviewer);
        return reviewer;
      };

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      const result = await workflow.review('owner/repo');
      assert.equal(result.discussions, 1, 'single-side topology should still dispatch plan review');
      assert.equal(enlisted.length, 1, 'review() should enlist a reviewer when none exists');
      assert.equal(enlisted[0].provider, 'openai',
        'fallback enlistment should use the available single-side provider');
      assert.equal(sent.length, 1, 'enlisted reviewer should receive one prompt');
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

    it('increments revision rounds on each changes-requested cycle', async function incrementsRounds(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 7, title: 'Plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 7, title: 'Plan', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [{ id: 'c1', body: 'Needs work', author: 'rev', created: '2026-01-01' }]
        }),
        issue: async () => { throw new Error('not found'); }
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

      assert.equal(workflow._revisionRounds.get(7) ?? 0, 0, 'starts at 0');

      await workflow.revise('owner/repo');
      assert.equal(workflow._revisionRounds.get(7), 1, 'first revise increments to 1');

      // Simulate planner completing the revision (label removed then
      // re-applied by reviewer) — clears the in-flight revision guard.
      workflow._revising.clear();

      await workflow.revise('owner/repo');
      assert.equal(workflow._revisionRounds.get(7), 2, 'second revise increments to 2');

      await orch.kill(planner.identity.name);
    });

    it('dispatches tiebreaker revision at maxRounds instead of auto-approving', async function tiebreakerDispatch(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let dispatched = false;

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 42, title: 'Stuck plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 42, title: 'Stuck plan', body: 'Detailed plan',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [
            { id: 'c1', body: 'Changes requested', author: 'rev', created: '2026-01-01' },
            { id: 'c2', body: 'Revised', author: 'plan', created: '2026-01-01' },
            { id: 'c3', body: 'Still needs work', author: 'rev', created: '2026-01-01' }
          ]
        }),
        issue: async () => { throw new Error('not found'); }
      };

      const config = new Config();
      config.merge({ watch: { maxRounds: 3 } });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // Simulate 2 prior rounds — next revise() will be round 3 (= maxRounds)
      workflow._revisionRounds.set(42, 2);

      const result = await workflow.revise('owner/repo');

      // At maxRounds, planner should still be dispatched with tiebreaker context
      // — NOT auto-approved. The tiebreaker gives the planner a focused chance.
      assert.equal(result.length, 1,
        'should dispatch planner for tiebreaker revision at maxRounds');
      assert.equal(result[0].number, 42);
      assert.equal(workflow._revisionRounds.get(42), 3, 'rounds should be incremented to maxRounds');

      await orch.kill(planner.identity.name);
    });

    it('HITL escalation when tiebreaker round fails', async function hitlEscalation(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let appliedLabels = [];
      let removeDiscussionLabelsCalled = false;
      let postedComment = '';

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 42, title: 'Stuck plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 42, title: 'Stuck plan', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [
            { id: 'c1', body: 'Changes requested', author: 'rev', created: '2026-01-01' },
            { id: 'c2', body: 'Revised with tiebreaker', author: 'plan', created: '2026-01-01' },
            { id: 'c3', body: 'Still rejected', author: 'rev', created: '2026-01-01' }
          ]
        }),
        applyDiscussionLabels: async (repo, id, labels) => { appliedLabels = labels; },
        removeDiscussionLabels: async () => { removeDiscussionLabelsCalled = true; },
        discussionComment: async (id, body) => { postedComment = body; },
        as: function scope() { return this; },
        issue: async () => { throw new Error('not found'); }
      };

      const config = new Config();
      config.merge({ watch: { maxRounds: 3 } });
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // Simulate 3 prior rounds (= maxRounds) — tiebreaker was already attempted
      // Next revise() will be round 4 (> maxRounds) — HITL escalation triggers
      workflow._revisionRounds.set(42, 3);

      const result = await workflow.revise('owner/repo');

      assert.ok(appliedLabels.includes('loreli:needs-attention'),
        'HITL escalation should apply loreli:needs-attention');
      assert.ok(!appliedLabels.includes('loreli:approved'),
        'HITL escalation must NOT apply loreli:approved');
      assert.ok(!removeDiscussionLabelsCalled,
        'HITL escalation must NOT remove loreli:changes-requested');
      const { has } = await import('loreli/marker');
      assert.ok(has(postedComment, 'hitl'),
        'HITL escalation should post discussion comment with hitl marker');
      assert.deepEqual(result, [],
        'should return empty — no revision dispatched, discussion escalated to human');

      await orch.kill(planner.identity.name);
    });

    it('detects open issue blocker via LLM and parks discussion', async function detectsBlocker(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let appliedLabels = [];
      let postedComment = '';

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 10, title: 'Docs plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 10, title: 'Docs plan', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [
            { id: 'c1', body: 'This depends on #5 being merged first.', author: 'rev', created: '2026-01-01' }
          ]
        }),
        applyDiscussionLabels: async (repo, id, labels) => { appliedLabels = labels; },
        discussionComment: async (id, body) => { postedComment = body; },
        issue: async (repo, num) => {
          if (num === 5) return { number: 5, state: 'open', title: 'Implementation' };
          throw new Error('not found');
        }
      };

      const config = new Config();
      const blockerBackends = {
        async oneshot() { return '{"blockers":[5],"references":[]}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: blockerBackends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      const result = await workflow.revise('owner/repo');

      assert.ok(appliedLabels.includes('loreli:blocked'),
        'should apply loreli:blocked label when blocker detected');
      assert.ok(postedComment.includes('#5'),
        'should post comment identifying the blocker');
      assert.deepEqual(result, [],
        'should return empty — discussion parked, planner NOT dispatched');
      assert.equal(workflow._revisionRounds.get(10) ?? 0, 0,
        'should NOT increment revision rounds for blocked discussions');
      assert.ok(workflow._blocked.has(10),
        'should store discussion in _blocked map');

      await orch.kill(planner.identity.name);
    });

    it('ignores informational references classified by LLM', async function ignoresInformational(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 10, title: 'Plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 10, title: 'Plan', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [
            { id: 'c1', body: 'See #3 for prior art on this approach.', author: 'rev', created: '2026-01-01' }
          ]
        }),
        issue: async () => { throw new Error('not found'); }
      };

      const config = new Config();
      const infoBackends = {
        async oneshot() { return '{"blockers":[],"references":[3]}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: infoBackends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      const result = await workflow.revise('owner/repo');

      assert.equal(result.length, 1,
        'should dispatch planner for normal revision — #3 is informational');
      assert.ok(!workflow._blocked.has(10),
        'should NOT block discussion for informational references');

      await orch.kill(planner.identity.name);
    });

    it('proceeds with revision when comment has no blocker signals', async function noBlockerSignals(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = {
        discussions: async () => [
          { id: 'd1', number: 10, title: 'Plan', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 10, title: 'Plan', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [
            { id: 'c1', body: 'See #5 for additional context.', author: 'rev', created: '2026-01-01' }
          ]
        }),
        issue: async () => { throw new Error('not found'); }
      };

      const config = new Config();
      const infoBackends = {
        async oneshot() { return '{"blockers":[],"references":[5]}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: infoBackends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      const result = await workflow.revise('owner/repo');

      assert.equal(result.length, 1,
        'should dispatch planner normally when comment has no blocker signals');
      assert.ok(!workflow._blocked.has(10),
        'should NOT block when comment has no blocker signals');

      await orch.kill(planner.identity.name);
    });

    it('does not increment _revisionRounds for blocked discussions', async function blockedNoIncrement(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let appliedLabels = [];
      const hub = {
        discussions: async () => [
          { id: 'd1', number: 10, title: 'Docs', body: 'x', labels: ['loreli:changes-requested'], closed: false }
        ],
        discussion: async () => ({
          id: 'd1', number: 10, title: 'Docs', body: 'x',
          labels: ['loreli:changes-requested'], closed: false,
          comments: [{ id: 'c1', body: 'Blocked by #5', author: 'rev', created: '2026-01-01' }]
        }),
        applyDiscussionLabels: async (repo, id, labels) => { appliedLabels = labels; },
        discussionComment: async () => ({}),
        issue: async (repo, num) => {
          if (num === 5) return { number: 5, state: 'open', title: 'Impl' };
          throw new Error('not found');
        }
      };

      const config = new Config();
      const blockerBackends = {
        async oneshot() { return '{"blockers":[5],"references":[]}'; },
        recordFailure() {}
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: blockerBackends, storage, config
      });

      const planner = await createAgent(backends, registry, 'planner');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      workflow._revisionRounds.set(10, 1);

      await workflow.revise('owner/repo');

      assert.equal(workflow._revisionRounds.get(10), 1,
        'round counter must not increment for blocked discussions');

      await orch.kill(planner.identity.name);
    });
  });

  // ── Unblock ────────────────────────────────────────────

  describe('#unblock', function unblockSuite() {
    it('unblocks discussion when blocking issue is closed', async function unblocksResolved(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let removedLabels = [];
      let postedComment = '';

      const hub = {
        discussions: async () => [],
        removeDiscussionLabels: async (repo, id, labels) => { removedLabels = labels; },
        discussionComment: async (id, body) => { postedComment = body; },
        as: function scope() { return this; },
        issue: async (repo, num) => {
          if (num === 5) return { number: 5, state: 'closed', title: 'Impl' };
          throw new Error('not found');
        }
      };

      const config = new Config();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      // Provide a client identity so unblock() can scope the hub for comments
      orch.clientIdentity = { name: 'test-client', provider: 'test' };

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';

      // Seed blocked state
      workflow._blocked.set(10, { id: 'd1', blockers: [5] });

      await workflow.unblock('owner/repo');

      assert.ok(removedLabels.includes('loreli:blocked'),
        'should remove loreli:blocked label');
      assert.ok(removedLabels.includes('loreli:changes-requested'),
        'should remove loreli:changes-requested label');
      assert.ok(postedComment.includes('#5'),
        'should post comment about resolved blocker');
      assert.ok(!workflow._blocked.has(10),
        'should remove discussion from _blocked map');
    });

    it('keeps discussion blocked when blocker is still open', async function keepsBlocked() {
      const hub = {
        discussions: async () => [],
        issue: async (repo, num) => {
          if (num === 5) return { number: 5, state: 'open', title: 'Impl' };
          throw new Error('not found');
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      workflow._blocked.set(10, { id: 'd1', blockers: [5] });

      await workflow.unblock('owner/repo');

      assert.ok(workflow._blocked.has(10),
        'should keep discussion blocked when blocker is still open');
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

    it('carries loreli:refactor label from discussion to promoted issue', async function labelCarry(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let capturedLabels = null;
      const hub = {
        discussions: async () => [
          {
            id: 'd1', number: 1, title: '[bug] Broken parser',
            body: 'The parser throws on empty input',
            labels: ['loreli:approved', 'loreli:refactor'],
            closed: false
          }
        ],
        as() {
          return {
            open: async (repo, opts) => {
              capturedLabels = opts.labels;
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

      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      const result = await workflow.promote('owner/repo');

      assert.equal(result.length, 1);
      assert.ok(capturedLabels, 'open should receive labels');
      assert.ok(capturedLabels.includes('loreli:refactor'),
        'promoted issue must carry loreli:refactor label');
    });

    it('does not pass extra labels for non-refactor discussions', async function noLabelCarryNormal(t) {
      if (await skipWithoutBackends(t, backends)) return;

      let capturedLabels = undefined;
      const hub = {
        discussions: async () => [
          {
            id: 'd1', number: 1, title: 'Regular plan',
            body: 'Normal planning discussion',
            labels: ['loreli:approved'],
            closed: false
          }
        ],
        as() {
          return {
            open: async (repo, opts) => {
              capturedLabels = opts.labels;
              return { number: 43, title: opts.title ?? 'Plan' };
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

      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.promote('owner/repo');

      assert.equal(capturedLabels, undefined,
        'non-refactor discussions should not pass extra labels');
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

    it('shuts down discussion reviewers when all discussions are resolved', async function shutdownReviewers(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const hub = discussionClaimAware({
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
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      await orch.spawn(planner);
      await orch.spawn(reviewer);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      workflow._discussionReviewer = reviewer.identity.name;
      await workflow.promote('owner/repo');

      // After promotion of the ONLY discussion, reviewers should also shut down
      const remainingReviewers = [...orch.agents.values()]
        .filter(function isReviewer(a) { return a.role === 'reviewer'; });
      assert.equal(remainingReviewers.length, 0,
        'discussion reviewers should be shut down when all discussions are resolved');
    });

    it('keeps discussion reviewers alive when unresolved discussions remain', async function keepsReviewerAlive(t) {
      if (await skipWithoutBackends(t, backends)) return;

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
      const reviewer = await createAgent(backends, registry, 'reviewer', 'openai');
      await orch.spawn(planner);
      await orch.spawn(reviewer);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.promote('owner/repo');

      // Reviewer must stay alive — discussion #2 still needs work
      const remainingReviewers = [...orch.agents.values()]
        .filter(function isReviewer(a) { return a.role === 'reviewer'; });
      assert.equal(remainingReviewers.length, 1,
        'discussion reviewers must stay alive when unresolved discussions remain');

      await orch.kill(planner.identity.name);
      await orch.kill(reviewer.identity.name);
    });

    it('clears _reviewing and _inflight state when all discussions are resolved', async function clearsState(t) {
      if (await skipWithoutBackends(t, backends)) return;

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

      const planner = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(planner);

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      workflow._reviewing = 1;
      workflow._inflight.add(1);

      await workflow.promote('owner/repo');

      assert.equal(workflow._reviewing, null,
        '_reviewing must be cleared when all discussions are resolved');
      assert.equal(workflow._inflight.size, 0,
        '_inflight must be cleared when all discussions are resolved');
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

    it('stamps promoted issues with loreli:plan objective metadata', async function stampsPlanMarker() {
      let captured = '';
      const hub = {
        discussions: async () => [
          { id: 'd1', number: 1, title: 'Plan', body: 'Do the thing', labels: ['loreli:approved'], closed: false }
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
      orch.clientIdentity = registry.acquire('transformers', 'anthropic');

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      workflow.objective = 'Build auth system';
      await workflow.promote('owner/repo');

      const { has, parse } = await import('loreli/marker');
      assert.ok(has(captured, 'plan'), 'promoted issue body must contain loreli:plan marker');
      const data = parse(captured, 'plan');
      assert.equal(data?.objective, 'Build auth system');
      assert.equal(data?.discussion, '1');
    });
  });

  // ── Link (sub-issues) ───────────────────────────────

  describe('#link', function linkSuite() {
    it('is a no-op when fewer than 2 child issues exist', async function noChildren() {
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;
      const hub = {
        issues: async () => [
          { id: 100, number: 10, title: 'Only child', body: stamped, labels: ['loreli'], state: 'open' }
        ]
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      // Should not throw — just skip
      await workflow.link('owner/repo');
    });

    it('creates parent issue when 2+ child issues exist', async function createsParent() {
      let createdParent = null;
      const subCalls = [];
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) return [];
          return [
            { id: 100, number: 10, title: 'Task A', body: stamped, labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Task B', body: stamped, labels: ['loreli'], state: 'open' }
          ];
        },
        as() {
          return {
            open: async (repo, opts) => {
              createdParent = opts;
              return { id: 999, number: 50, title: opts.title, body: opts.body, state: 'open', labels: opts.labels ?? [] };
            }
          };
        },
        subs: async () => [],
        sub: async (repo, parent, childId) => {
          subCalls.push({ parent, childId });
          return { id: childId, number: childId, title: 'linked' };
        },
        parse: (repo) => repo.split('/')
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.clientIdentity = registry.acquire('transformers', 'anthropic');

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.objective = 'Build auth system';
      await workflow.link('owner/repo');

      assert.ok(createdParent, 'should have created a parent issue');
      assert.equal(createdParent.title, 'Build auth system');
      assert.ok(createdParent.body.includes('<!-- loreli:parent'), 'parent body must contain marker');
      assert.ok(createdParent.labels.includes('loreli:parent'), 'parent must have loreli:parent label');

      assert.equal(subCalls.length, 2, 'should link both children');
      assert.deepEqual(subCalls.map(function id(c) { return c.childId; }).sort(), [100, 200]);
    });

    it('scopes parent creation and linking by objective marker', async function objectiveScopedLinking() {
      const objectiveA = 'Objective A';
      const objectiveB = 'Objective B';
      const childA = [
        'Task A',
        mark('agent', { name: 'optimus-0', role: 'action' }),
        mark('plan', { objective: objectiveA, discussion: '1' })
      ].join('\n');
      const childB = [
        'Task B',
        mark('agent', { name: 'optimus-0', role: 'action' }),
        mark('plan', { objective: objectiveA, discussion: '2' })
      ].join('\n');
      const childC = [
        'Task C',
        mark('agent', { name: 'optimus-0', role: 'action' }),
        mark('plan', { objective: objectiveB, discussion: '3' })
      ].join('\n');
      const childD = [
        'Task D',
        mark('agent', { name: 'optimus-0', role: 'action' }),
        mark('plan', { objective: objectiveB, discussion: '4' })
      ].join('\n');

      const opened = [];
      const subCalls = [];
      let nextParent = 50;
      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) return [];
          return [
            { id: 100, number: 10, title: 'Task A', body: childA, labels: ['loreli'], state: 'open' },
            { id: 101, number: 11, title: 'Task B', body: childB, labels: ['loreli'], state: 'open' },
            { id: 200, number: 20, title: 'Task C', body: childC, labels: ['loreli'], state: 'open' },
            { id: 201, number: 21, title: 'Task D', body: childD, labels: ['loreli'], state: 'open' }
          ];
        },
        as() {
          return {
            open: async (repo, opts) => {
              const number = nextParent++;
              opened.push({ number, title: opts.title, body: opts.body });
              return { id: 900 + number, number, title: opts.title, body: opts.body, state: 'open', labels: opts.labels ?? [] };
            }
          };
        },
        subs: async () => [],
        sub: async (repo, parent, childId) => {
          subCalls.push({ parent, childId });
          return { id: childId, number: childId, title: 'linked' };
        },
        parse: (repo) => repo.split('/')
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.clientIdentity = registry.acquire('transformers', 'anthropic');

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.link('owner/repo');

      assert.equal(opened.length, 2, 'should create one parent per objective group');
      assert.deepEqual(opened.map(function title(p) { return p.title; }).sort(), [objectiveA, objectiveB]);

      const parentForA = new Set(subCalls
        .filter(function forA(call) { return call.childId === 100 || call.childId === 101; })
        .map(function parent(call) { return call.parent; }));
      const parentForB = new Set(subCalls
        .filter(function forB(call) { return call.childId === 200 || call.childId === 201; })
        .map(function parent(call) { return call.parent; }));

      assert.equal(parentForA.size, 1, 'objective A children should share one parent');
      assert.equal(parentForB.size, 1, 'objective B children should share one parent');
      assert.notEqual([...parentForA][0], [...parentForB][0],
        'different objectives should not share a parent issue');
    });

    it('links new children to existing parent', async function linksToExisting() {
      const subCalls = [];
      const { mark: mkr } = await import('loreli/marker');
      const parentBody = `## Objective\n\nBuild auth\n\n${mkr('parent', { objective: 'Build auth' })}`;
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) {
            return [{ id: 999, number: 50, title: 'Build auth', body: parentBody, labels: ['loreli:parent'], state: 'open' }];
          }
          return [
            { id: 999, number: 50, title: 'Build auth', body: parentBody, labels: ['loreli:parent', 'loreli'], state: 'open' },
            { id: 100, number: 10, title: 'Task A', body: stamped, labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Task B', body: stamped, labels: ['loreli'], state: 'open' }
          ];
        },
        subs: async () => [{ id: 100, number: 10, title: 'Task A', state: 'open' }],
        sub: async (repo, parent, childId) => {
          subCalls.push({ parent, childId });
          return { id: childId, number: childId, title: 'linked' };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.link('owner/repo');

      // Only child 200 should be linked (100 is already linked)
      assert.equal(subCalls.length, 1, 'should only link the unlinked child');
      assert.equal(subCalls[0].childId, 200);
      assert.equal(subCalls[0].parent, 50);
    });

    it('is idempotent when all children already linked', async function idempotent() {
      const subCalls = [];
      const { mark: mkr } = await import('loreli/marker');
      const parentBody = `## Objective\n\nTest\n\n${mkr('parent', { objective: 'Test' })}`;
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) {
            return [{ id: 999, number: 50, title: 'Test', body: parentBody, labels: ['loreli:parent'], state: 'open' }];
          }
          return [
            { id: 999, number: 50, title: 'Test', body: parentBody, labels: ['loreli:parent', 'loreli'], state: 'open' },
            { id: 100, number: 10, title: 'Task A', body: stamped, labels: ['loreli'], state: 'open' }
          ];
        },
        subs: async () => [{ id: 100, number: 10, title: 'Task A', state: 'open' }],
        sub: async (repo, parent, childId) => { subCalls.push({ parent, childId }); }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.link('owner/repo');

      assert.equal(subCalls.length, 0, 'no sub() calls when all children already linked');
    });

    it('deduplicates racing parents keeping lowest number', async function dedupRace() {
      const { mark: mkr } = await import('loreli/marker');
      const body1 = `Parent\n${mkr('parent', { objective: 'X' })}`;
      const body2 = `Parent\n${mkr('parent', { objective: 'X' })}`;
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;
      const closedIssues = [];
      const subCalls = [];

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) {
            return [
              { id: 998, number: 50, title: 'Parent A', body: body1, labels: ['loreli:parent'], state: 'open' },
              { id: 999, number: 51, title: 'Parent B', body: body2, labels: ['loreli:parent'], state: 'open' }
            ];
          }
          return [
            { id: 100, number: 10, title: 'Task A', body: stamped, labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Task B', body: stamped, labels: ['loreli'], state: 'open' }
          ];
        },
        as() {
          return {
            comment: async () => ({})
          };
        },
        parse: (repo) => repo.split('/'),
        client: {
          issues: {
            update: async (opts) => { closedIssues.push(opts.issue_number); }
          }
        },
        subs: async () => [],
        sub: async (repo, parent, childId) => {
          subCalls.push({ parent, childId });
          return { id: childId, number: childId, title: 'linked' };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.clientIdentity = registry.acquire('transformers', 'anthropic');

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.link('owner/repo');

      // The higher-numbered parent (#51) should be closed
      assert.deepEqual(closedIssues, [51], 'should close the duplicate parent with higher number');

      // Children should be linked to the surviving parent (#50)
      assert.equal(subCalls.length, 2);
      assert.ok(subCalls.every(function toParent(c) { return c.parent === 50; }),
        'all children should link to the lowest-numbered parent');
    });

    it('excludes human-created issues without agent marker from linking', async function excludesHuman() {
      const subCalls = [];
      const { mark: mkr } = await import('loreli/marker');
      const parentBody = `## Objective\n\nAuth\n\n${mkr('parent', { objective: 'Auth' })}`;
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) {
            return [{ id: 999, number: 50, title: 'Auth', body: parentBody, labels: ['loreli:parent'], state: 'open' }];
          }
          return [
            { id: 999, number: 50, title: 'Auth', body: parentBody, labels: ['loreli:parent', 'loreli'], state: 'open' },
            { id: 100, number: 10, title: 'Agent task', body: stamped, labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Human task', body: 'Plain text with no agent marker', labels: ['loreli'], state: 'open' }
          ];
        },
        subs: async () => [],
        sub: async (repo, parent, childId) => {
          subCalls.push({ parent, childId });
          return { id: childId, number: childId, title: 'linked' };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.link('owner/repo');

      // Only the agent-stamped issue should be linked — human-created is excluded
      assert.equal(subCalls.length, 1, 'should only link agent-stamped child');
      assert.equal(subCalls[0].childId, 100);
    });

    it('ignores all children when none have agent markers', async function noAgentMarkers() {
      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) return [];
          return [
            { id: 100, number: 10, title: 'Human A', body: 'no marker', labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Human B', body: 'also no marker', labels: ['loreli'], state: 'open' }
          ];
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.link('owner/repo');
      // No parent created, no errors — silently skipped
    });

    it('stores objective in plan()', async function storesObjective() {
      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' })
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      // Mock a planner agent in the orchestrator
      orch.agents = new Map([['mock', { role: 'planner', identity: { name: 'mock' } }]]);

      const workflow = new PlannerWorkflow(orch, hub);

      // Override dispatch to no-op
      workflow.dispatch = async () => {};

      await workflow.plan('owner/repo', 'Build the auth system');
      assert.equal(workflow.objective, 'Build the auth system');
    });

    it('reactor includes link handler after promote', function reactorHasLink() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new PlannerWorkflow(orch, null);
      const handlers = workflow.reactor();

      assert.equal(typeof handlers.link, 'function', 'reactor must include link handler');

      const keys = Object.keys(handlers);
      assert.ok(keys.indexOf('promote') < keys.indexOf('link'),
        'link must come after promote in reactor order');
    });

    it('uses fallback objective when this.objective is null', async function fallbackObjective() {
      let createdTitle = null;
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) return [];
          return [
            { id: 100, number: 10, title: 'Task A', body: stamped, labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Task B', body: stamped, labels: ['loreli'], state: 'open' }
          ];
        },
        as() {
          return {
            open: async (repo, opts) => {
              createdTitle = opts.title;
              return { id: 999, number: 50, title: opts.title, body: opts.body, state: 'open', labels: [] };
            }
          };
        },
        subs: async () => [],
        sub: async () => ({ id: 1, number: 1, title: 'x' }),
        parse: (repo) => repo.split('/')
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.clientIdentity = registry.acquire('transformers', 'anthropic');

      const workflow = new PlannerWorkflow(orch, hub);
      // objective is null — should use fallback
      await workflow.link('owner/repo');

      assert.equal(createdTitle, 'Planning objective', 'should use fallback title');
    });

    it('defers parent creation by one tick after promote sets _justPromoted', async function deferAfterPromote() {
      let linkCalled = false;
      const stamped = `Task\n${mark('agent', { name: 'optimus-0', role: 'action' })}`;

      const hub = {
        issues: async (repo, opts) => {
          if (opts?.labels?.includes('loreli:parent')) return [];
          return [
            { id: 100, number: 10, title: 'Task A', body: stamped, labels: ['loreli'], state: 'open' },
            { id: 200, number: 11, title: 'Task B', body: stamped, labels: ['loreli'], state: 'open' }
          ];
        },
        as() {
          return {
            open: async (repo, opts) => {
              linkCalled = true;
              return { id: 999, number: 50, title: opts.title, body: opts.body, state: 'open', labels: [] };
            }
          };
        },
        subs: async () => [],
        sub: async () => ({ id: 1, number: 1, title: 'x' }),
        parse: (repo) => repo.split('/')
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      orch.clientIdentity = registry.acquire('transformers', 'anthropic');

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.objective = 'Test deferral';

      // Simulate promote() having just run
      workflow._justPromoted = true;

      // First call defers — should NOT create parent
      await workflow.link('owner/repo');
      assert.equal(linkCalled, false, 'link() must defer when _justPromoted is set');
      assert.equal(workflow._justPromoted, false, 'flag must be cleared after deferral');

      // Second call proceeds normally
      await workflow.link('owner/repo');
      assert.equal(linkCalled, true, 'link() must run on the next tick');
    });
  });

  // ── Hydrate ──────────────────────────────────────────

  describe('#hydrate', function hydrateSuite() {
    it('populates _blocked from loreli:blocked label', async function hydrateBlocked() {
      const hub = {
        discussions: async () => [{
          number: 5, closed: false, id: 'D_5',
          labels: ['loreli:blocked', 'loreli:changes-requested']
        }],
        discussion: async () => ({
          number: 5, id: 'D_5', comments: [
            { body: 'Blocked by open items: #10, #20. Will resume review when resolved.' }
          ]
        })
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-1';
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._blocked.has(5), 'discussion #5 should be blocked');
      assert.deepEqual(workflow._blocked.get(5).blockers, [10, 20]);
    });

    it('populates _inflight from review-claim markers', async function hydrateInflight() {
      const hub = {
        discussions: async () => [{
          number: 7, closed: false, id: 'D_7',
          labels: []
        }],
        discussion: async () => ({
          number: 7, id: 'D_7', comments: [
            { body: `${mark('review-claim', { agent: 'reviewer-0' })}` }
          ]
        })
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-1';
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._inflight.has(7), 'discussion #7 should be in-flight');
    });

    it('populates _revisionRounds from review-claim count', async function hydrateRounds() {
      const hub = {
        discussions: async () => [{
          number: 3, closed: false, id: 'D_3',
          labels: ['loreli:changes-requested']
        }],
        discussion: async () => ({
          number: 3, id: 'D_3', comments: [
            { body: `${mark('review-claim', { agent: 'rev-0' })}` },
            { body: 'Some feedback' },
            { body: `${mark('review-claim', { agent: 'rev-0' })}` },
            { body: 'More feedback' },
            { body: `${mark('review-claim', { agent: 'rev-0' })}` }
          ]
        })
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-1';
      await workflow.hydrate('owner/repo');

      assert.equal(workflow._revisionRounds.get(3), 3,
        'should derive round count from review-claim markers');
    });

    it('skips closed discussions', async function hydrateSkipsClosed() {
      const hub = {
        discussions: async () => [{
          number: 99, closed: true, id: 'D_99',
          labels: ['loreli:blocked']
        }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-1';
      await workflow.hydrate('owner/repo');

      assert.ok(!workflow._blocked.has(99), 'closed discussions should be skipped');
    });

    it('is a no-op when category resolution fails', async function hydrateNoCat() {
      const hub = {
        category: async () => { throw new Error('not found'); },
        discussions: async () => { throw new Error('should not be called'); }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });

      const workflow = new PlannerWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.equal(workflow._blocked.size, 0);
      assert.equal(workflow._inflight.size, 0);
      assert.equal(workflow.categoryId, null, 'categoryId should stay null on failure');
    });

    it('lazily resolves categoryId when null', async function hydrateLazy() {
      const hub = {
        category: async () => ({ id: 'cat-lazy', repositoryId: 'repo-lazy' }),
        discussions: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });

      const workflow = new PlannerWorkflow(orch, hub);
      assert.equal(workflow.categoryId, null, 'starts null');
      await workflow.hydrate('owner/repo');

      assert.equal(workflow.categoryId, 'cat-lazy', 'categoryId should be lazily resolved');
      assert.equal(workflow.repositoryId, 'repo-lazy', 'repositoryId should be lazily resolved');
    });

    it('includes hydrate in reactor handler map', function reactorHasHydrate() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config: new Config()
      });
      const workflow = new PlannerWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers['planner-hydrate'], 'should have planner-hydrate handler');
      assert.equal(typeof handlers['planner-hydrate'], 'function');
    });
  });

  // ── Reap (HITL Timeout) ────────────────────────────────

  describe('#reap', function reapSuite() {
    it('marks stale discussions when HITL timeout exceeded', async function reapStale() {
      let appliedLabels = [];
      let postedComment = '';
      const { mark: mkr } = await import('loreli/marker');

      const hub = {
        discussions: async () => [{
          number: 10,
          closed: false,
          labels: ['loreli:needs-attention']
        }],
        discussion: async () => ({
          id: 'd1', number: 10, title: 'Stuck plan', body: 'x',
          labels: ['loreli:needs-attention'], closed: false,
          comments: [{
            id: 'c1',
            body: `${mkr('hitl')}\n**Needs human attention**`,
            author: 'bot',
            created_at: new Date(Date.now() - 4 * 86400000).toISOString()
          }]
        }),
        applyDiscussionLabels: async (repo, id, labels) => { appliedLabels.push(...labels); },
        discussionComment: async (id, body) => { postedComment = body; },
        as: function scope() { return this; }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 }, reviewers: ['alice'] });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      orch.clientIdentity = { name: 'test-client', provider: 'test' };

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.reap('owner/repo');

      assert.ok(appliedLabels.includes('loreli:stale'),
        'reap must apply loreli:stale when HITL timeout exceeded');
      assert.ok(postedComment.includes('HITL reminder'),
        'reap must post a reminder comment');
      assert.ok(postedComment.includes('@alice'),
        'reap must mention configured reviewers');
    });

    it('skips discussions within HITL timeout', async function reapWithinTimeout() {
      let appliedLabels = [];
      const { mark: mkr } = await import('loreli/marker');

      const hub = {
        discussions: async () => [{
          number: 10,
          closed: false,
          labels: ['loreli:needs-attention']
        }],
        discussion: async () => ({
          id: 'd1', number: 10, title: 'Plan', body: 'x',
          labels: ['loreli:needs-attention'], closed: false,
          comments: [{
            id: 'c1',
            body: `${mkr('hitl')}\n**Needs human attention**`,
            author: 'bot',
            created_at: new Date(Date.now() - 60000).toISOString()
          }]
        }),
        applyDiscussionLabels: async (repo, id, labels) => { appliedLabels.push(...labels); }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.reap('owner/repo');

      assert.equal(appliedLabels.length, 0,
        'reap must not label discussions within the timeout period');
    });

    it('skips discussions already marked loreli:stale', async function reapSkipsStale() {
      let discussionFetched = false;

      const hub = {
        discussions: async () => [{
          number: 10,
          closed: false,
          labels: ['loreli:needs-attention', 'loreli:stale']
        }],
        discussion: async () => { discussionFetched = true; return {}; }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.reap('owner/repo');

      assert.ok(!discussionFetched,
        'reap must skip discussions already labeled loreli:stale');
    });

    it('is a no-op when hitl.timeout is null', async function reapDisabled() {
      let discussionsCalled = false;

      const hub = {
        discussions: async () => { discussionsCalled = true; return []; }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: null } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new PlannerWorkflow(orch, hub);
      workflow.categoryId = 'cat-123';
      await workflow.reap('owner/repo');

      assert.ok(!discussionsCalled,
        'reap must be a no-op when hitl.timeout is null');
    });

    it('is a no-op when categoryId is not set', async function reapNoCategory() {
      let discussionsCalled = false;

      const hub = {
        discussions: async () => { discussionsCalled = true; return []; }
      };

      const config = new Config();
      config.merge({ hitl: { timeout: 259200000 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new PlannerWorkflow(orch, hub);
      // categoryId is null — not set yet
      await workflow.reap('owner/repo');

      assert.ok(!discussionsCalled,
        'reap must be a no-op when categoryId is not set');
    });

    it('includes planner-reap handler in reactor', function reactorHasReap() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const workflow = new PlannerWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers['planner-reap'], 'reactor should have planner-reap handler');
      assert.equal(typeof handlers['planner-reap'], 'function');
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

    it('contains autonomous-mode directives prohibiting interactive behavior', async function autonomousMode() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const workflow = new PlannerWorkflow(orch, null);
      const rendered = await workflow.render({
        name: 'soundwave-0',
        repo: 'owner/repo',
        faction: 'decepticon',
        provider: 'anthropic',
        objective: 'Build auth',
        plan: true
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
