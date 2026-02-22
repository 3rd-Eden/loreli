/**
 * ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 * ┃                        DO NOT MODIFY TO MAKE PASS                    ┃
 * ┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫
 * ┃                                                                      ┃
 * ┃  These tests validate the FULL autonomous Loreli workflow using       ┃
 * ┃  real AI agents, real GitHub, and default configuration.              ┃
 * ┃                                                                      ┃
 * ┃  EVERY failure is a bug in the system — not in the test.             ┃
 * ┃                                                                      ┃
 * ┃  Rules:                                                              ┃
 * ┃   - Do NOT add skip guards or conditional skips.                     ┃
 * ┃   - Do NOT tune config values to make tests pass faster.             ┃
 * ┃   - Do NOT add cleanup/teardown hooks — the workflow cleans itself.  ┃
 * ┃   - Do NOT increase timeouts to work around slow behavior.           ┃
 * ┃   - Do NOT mock, stub, or fake any part of the system.               ┃
 * ┃   - Do NOT make API calls that simulate agent behavior.              ┃
 * ┃                                                                      ┃
 * ┃  If a test fails, fix the system — not the test.                     ┃
 * ┃                                                                      ┃
 * ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { has } from 'loreli/marker';
import {
  setup, poll, target, TEST_REPO, skipForTopology,
  PLAN_TIMEOUT, PROMOTE_TIMEOUT, WORK_TIMEOUT,
  REVIEW_TIMEOUT, MERGE_TIMEOUT, CLOSE_TIMEOUT,
  CLEANUP_TIMEOUT
} from '../shared/helpers.js';

/**
 * The single-provider decimal-to-binary challenge objective — the plan that the
 * planner agent receives, reviews, promotes, and action agents implement.
 *
 * @type {string}
 */
const OBJECTIVE = [
  'Write a program in JavaScript that takes in a number greater than or equal to 0',
  'and outputs its representation in binary (base 2).',
  'This should be added to a folder called "solo-golf".',
  'Your submission should be named after your agent name, and the issue number of your task.',
  'Include a README.md in the solo-golf folder describing the work.',
  '',
  'Requirements:',
  '- No built-in binary conversion functions.',
  '- More generally, any base conversion function is considered to be disallowed.',
  '- Letters can be uppercase or lowercase.',
  '- It should work at least for all inputs greater than 0 up to the language\'s default type limit.',
  '- Leading zeros in the output is fine.',
  '- This is code-golf, so shortest code wins.'
].join('\n');

/**
 * Build the human-issued cleanup task body using the runtime-configured
 * merge target branch.
 *
 * @param {string} branch - Effective merge target branch.
 * @returns {string} Issue body.
 */
function cleanupBody(branch) {
  return [
    'The `solo-golf/` folder was created as part of a previous coding challenge.',
    'Please remove the entire `solo-golf/` directory from the repository.',
    '',
    'Acceptance criteria:',
    `- The \`solo-golf/\` folder and all its contents are deleted from the \`${branch}\` branch.`,
    '- A pull request is created that references this issue.',
    '- The PR should have a clear description of what was removed and why.'
  ].join('\n');
}

const TOPOLOGY_SKIP = await skipForTopology('single');
if (TOPOLOGY_SKIP) console.log(`[e2e] Skipping single/full-workflow.test.js: ${TOPOLOGY_SKIP}`);

describe('E2E: autonomous workflow (single-side)', { skip: Boolean(TOPOLOGY_SKIP) }, function autonomousWorkflow() {
  /** @type {import('../shared/helpers.js').Loreli} */
  let loreli;

  /** @type {import('@modelcontextprotocol/sdk/client/index.js').Client} */
  let client;

  /**
   * Shared state that flows from Test 1 to Test 2.
   * Test 2 depends on Test 1's merged result (the solo-golf/ folder).
   *
   * The planner may decompose the objective into multiple discussions.
   * All arrays track the N items flowing through the pipeline.
   */
  const state = {
    categoryId: null,
    mergeBase: null,
    test1Discussions: [],
    test1Issues: [],
    test1PRs: [],
    test2Issue: null,
    test2PR: null
  };

  before(async function init() {
    const result = await setup();
    loreli = result.loreli;
    client = result.client;
  });

  // ── Test 1: Full Autonomous Workflow ─────────────────

  describe('Test 1: plan -> review -> promote -> claim -> PR -> review -> merge -> close', function fullWorkflow() {
    it('starts the target repository with default config', async function start() {
      const result = await client.callTool({
        name: 'start',
        arguments: { repo: TEST_REPO }
      });

      assert.ok(!result.isError, `start failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('Started'));
    });

    it('resolves merge target from target repo configuration', async function resolveMergeBase() {
      const info = await target(loreli, TEST_REPO);
      state.mergeBase = info.mergeBase;
      assert.ok(state.mergeBase, 'merge base branch should resolve from repo config');
    });

    it('adds a planner agent', async function addPlanner() {
      // Provider omitted — system picks randomly from available backends.
      // This ensures different models get planning exposure across runs.
      const result = await client.callTool({
        name: 'add_agent',
        arguments: { role: 'planner' }
      });

      assert.ok(!result.isError, `add_agent planner failed: ${result.content?.[0]?.text}`);
    });

    it('starts planning with the solo-golf objective', async function startPlanning() {
      const result = await client.callTool({
        name: 'start_planning',
        arguments: { repo: TEST_REPO, objective: OBJECTIVE }
      });

      assert.ok(!result.isError, `start_planning failed: ${result.content?.[0]?.text}`);

      // Extract categoryId from context for polling
      state.categoryId = loreli.ctx.categoryId;
      assert.ok(state.categoryId, 'categoryId should be set in context after planning');
    });

    it('planner creates at least one discussion in the Loreli category', async function planningCreates() {
      const hub = loreli.ctx.hub;

      const discussions = await poll(async function checkDiscussion() {
        const list = await hub.discussions(TEST_REPO, state.categoryId);
        const open = list.filter(function notClosed(d) { return !d.closed; });
        return open.length >= 1 ? open : null;
      }, PLAN_TIMEOUT);

      assert.ok(discussions.length >= 1,
        `planner should create at least 1 discussion (got ${discussions.length})`);
      state.test1Discussions = discussions;
    });

    it('reviewer applies loreli:approved or loreli:changes-requested label to all discussions', async function planReview() {
      const hub = loreli.ctx.hub;

      await poll(async function checkLabels() {
        for (const disc of state.test1Discussions) {
          const d = await hub.discussion(TEST_REPO, disc.number);
          const labeled = d.labels.includes('loreli:approved') || d.labels.includes('loreli:changes-requested');
          if (!labeled) return null;
        }
        return true;
      }, REVIEW_TIMEOUT);
    });

    it('all discussions reach loreli:approved state (may iterate revise/review cycles)', async function planApproval() {
      const hub = loreli.ctx.hub;

      await poll(async function checkAllApproved() {
        for (const disc of state.test1Discussions) {
          const d = await hub.discussion(TEST_REPO, disc.number);
          if (!d.labels.includes('loreli:approved')) return null;
        }
        return true;
      }, REVIEW_TIMEOUT);
    });

    it('adds an action agent', async function addAction() {
      // Provider omitted — randomly selected, ensuring model diversity.
      const result = await client.callTool({
        name: 'add_agent',
        arguments: { role: 'action' }
      });

      assert.ok(!result.isError, `add_agent action failed: ${result.content?.[0]?.text}`);
    });

    it('starts the work cycle and reactor', async function startWork() {
      const result = await client.callTool({
        name: 'start_work',
        arguments: { repo: TEST_REPO }
      });

      // start_work may find no unclaimed issues yet (discussion not promoted);
      // that's fine — the reactor's promote handler will convert them
      assert.ok(!result.isError, `start_work failed: ${result.content?.[0]?.text}`);
    });

    it('reactor promotes all approved discussions to GitHub issues', async function promotion() {
      const hub = loreli.ctx.hub;
      const expected = state.test1Discussions.length;

      const issues = await poll(async function checkIssues() {
        const open = await hub.issues(TEST_REPO, { state: 'open' });
        return open.length >= expected ? open : null;
      }, PROMOTE_TIMEOUT);

      state.test1Issues = issues;
      assert.ok(issues.length >= expected,
        `expected ${expected} promoted issues, got ${issues.length}`);
    });

    it('all discussions are closed after promotion', async function discussionsClosed() {
      const hub = loreli.ctx.hub;

      await poll(async function checkAllClosed() {
        for (const disc of state.test1Discussions) {
          const d = await hub.discussion(TEST_REPO, disc.number);
          if (!d.closed) return null;
        }
        return true;
      }, PROMOTE_TIMEOUT);
    });

    it('reactor creates parent tracking issue and links sub-issues when multiple issues promoted', async function subIssueLinking() {
      const hub = loreli.ctx.hub;

      if (state.test1Issues.length < 2) {
        // Single-issue plan — link() is a no-op by design.
        // Verify no parent was created (would be a bug).
        const parents = await hub.issues(TEST_REPO, { state: 'open', labels: ['loreli:parent'] });
        assert.equal(parents.length, 0,
          'no parent tracking issue should exist for a single-issue plan');
        return;
      }

      // Multi-issue plan — link() creates a parent and wires sub-issues.
      // Poll until parent exists with all children linked.
      const parent = await poll(async function checkParent() {
        const parents = await hub.issues(TEST_REPO, { state: 'open', labels: ['loreli:parent'] });
        if (!parents.length) return null;

        const subs = await hub.subs(TEST_REPO, parents[0].number);
        return subs.length >= state.test1Issues.length ? parents[0] : null;
      }, PROMOTE_TIMEOUT);

      assert.ok(parent, 'a parent tracking issue should be created');
      assert.ok(has(parent.body, 'parent'), 'parent issue must contain a loreli:parent marker');

      const subs = await hub.subs(TEST_REPO, parent.number);
      assert.ok(subs.length >= state.test1Issues.length,
        `expected ${state.test1Issues.length} sub-issues, got ${subs.length}`);
    });

    it('reactor-driven work cycle claims promoted issues', async function workCycleClaims() {
      // The reactor's tick already runs the action work cycle, so the
      // action agent may have already claimed the first promoted issue.
      // A second start_work call would fail with "No action agents
      // available" if the only agent is busy — that's correct behavior.
      // We just verify the work cycle is running by checking the
      // orchestrator has at least one action agent registered.
      const agents = [...loreli.ctx.orchestrator.agents.values()];
      const action = agents.filter(function isAction(a) { return a.role === 'action'; });
      assert.ok(action.length >= 1,
        `expected at least 1 action agent, got ${action.length}`);
    });

    it('action agents claim all issues via comments', async function claimIssues() {
      const hub = loreli.ctx.hub;

      await poll(async function checkClaims() {
        for (const issue of state.test1Issues) {
          const comments = await hub.comments(TEST_REPO, issue.number);
          const claimed = comments.some(function hasClaim(c) {
            return has(c.body, 'claim');
          });
          if (!claimed) return null;
        }
        return true;
      }, WORK_TIMEOUT);
    });

    it('action agents open pull requests for all issues', async function openPRs() {
      const hub = loreli.ctx.hub;
      const expected = state.test1Issues.length;

      const prs = await poll(async function checkPRs() {
        const open = await hub.pulls(TEST_REPO, { state: 'open' });
        return open.length >= expected ? open : null;
      }, WORK_TIMEOUT);

      state.test1PRs = prs;
      assert.ok(prs.length >= expected,
        `expected ${expected} PRs, got ${prs.length}`);
    });

    it('reviewer agents submit reviews on all PRs', async function reviewsSubmitted() {
      const hub = loreli.ctx.hub;

      await poll(async function checkReviews() {
        for (const pr of state.test1PRs) {
          const reviews = await hub.reviews(TEST_REPO, pr.number);
          if (reviews.length === 0) return null;
        }
        return true;
      }, REVIEW_TIMEOUT);
    });

    it('all review cycles reach approval', async function approval() {
      const hub = loreli.ctx.hub;

      await poll(async function checkApprovals() {
        for (const pr of state.test1PRs) {
          const reviews = await hub.reviews(TEST_REPO, pr.number);
          const approved = reviews.some(function isApproved(r) {
            return r.state === 'APPROVED';
          });
          if (!approved) return null;
        }
        return true;
      }, REVIEW_TIMEOUT);
    });

    it('all PRs are merged automatically', async function merge() {
      const hub = loreli.ctx.hub;

      await poll(async function checkMerges() {
        for (const pr of state.test1PRs) {
          const full = await hub.pull(TEST_REPO, pr.number);
          assert.equal(full.base, state.mergeBase,
            `PR #${pr.number} merged into "${full.base}" instead of configured "${state.mergeBase}"`);
          if (!full.merged) return null;
        }
        return true;
      }, MERGE_TIMEOUT);
    });

    it('all original issues are closed', async function close() {
      const hub = loreli.ctx.hub;

      await poll(async function checkClosed() {
        for (const issue of state.test1Issues) {
          const full = await hub.issue(TEST_REPO, issue.number);
          if (full.state !== 'closed') return null;
        }
        return true;
      }, CLOSE_TIMEOUT);
    });

    it('stall detection shuts down idle agents', async function cleanup() {
      await poll(async function checkAgents() {
        return loreli.ctx.orchestrator.agents.size === 0 ? true : null;
      }, CLEANUP_TIMEOUT);
    });
  });

  // ── Test 2: Human-Created Issue ──────────────────────

  describe('Test 2: human issue -> claim -> PR -> review -> merge -> close', function humanIssue() {
    it('adds a fresh action agent for the cleanup task', async function addAction() {
      // Provider omitted — randomly selected.
      const result = await client.callTool({
        name: 'add_agent',
        arguments: { role: 'action' }
      });

      assert.ok(!result.isError, `add_agent action failed: ${result.content?.[0]?.text}`);
    });

    it('creates an issue directly via the hub (simulating a human)', async function createIssue() {
      const hub = loreli.ctx.hub;
      const identity = loreli.ctx.clientIdentity;

      // The issue instructs the agent to remove the solo-golf folder
      const issue = await hub.as(identity, 'action').open(TEST_REPO, {
        title: 'Remove the solo-golf folder',
        body: cleanupBody(state.mergeBase),
        labels: ['loreli']
      });

      state.test2Issue = issue;
      assert.ok(issue.number, 'created issue should have a number');
    });

    it('triggers start_work to assign the human-created issue', async function startWork() {
      const result = await client.callTool({
        name: 'start_work',
        arguments: { repo: TEST_REPO }
      });

      assert.ok(!result.isError, `start_work failed: ${result.content?.[0]?.text}`);
    });

    it('action agent claims the issue via comment', async function claimIssue() {
      const hub = loreli.ctx.hub;

      await poll(async function checkClaim() {
        const comments = await hub.comments(TEST_REPO, state.test2Issue.number);
        return comments.some(function hasClaim(c) {
          return has(c.body, 'claim');
        }) ? true : null;
      }, WORK_TIMEOUT);
    });

    it('action agent opens a pull request', async function openPR() {
      const hub = loreli.ctx.hub;

      const pr = await poll(async function checkPR() {
        const open = await hub.pulls(TEST_REPO, { state: 'open' });
        // Find the PR for Test 2 (not the already-merged Test 1 PR)
        return open.length > 0 ? open[0] : null;
      }, WORK_TIMEOUT);

      state.test2PR = pr;
      assert.ok(pr.number, 'PR should have a number');
    });

    it('reviewer agent submits a review', async function reviewSubmitted() {
      const hub = loreli.ctx.hub;

      await poll(async function checkReview() {
        const reviews = await hub.reviews(TEST_REPO, state.test2PR.number);
        return reviews.length > 0 ? true : null;
      }, REVIEW_TIMEOUT);
    });

    it('review cycle reaches approval', async function approval() {
      const hub = loreli.ctx.hub;

      await poll(async function checkApproval() {
        const reviews = await hub.reviews(TEST_REPO, state.test2PR.number);
        const approved = reviews.some(function isApproved(r) {
          return r.state === 'APPROVED';
        });
        return approved ? true : null;
      }, REVIEW_TIMEOUT);
    });

    it('PR is merged automatically', async function merge() {
      const hub = loreli.ctx.hub;

      await poll(async function checkMerge() {
        const pr = await hub.pull(TEST_REPO, state.test2PR.number);
        assert.equal(pr.base, state.mergeBase,
          `PR #${pr.number} merged into "${pr.base}" instead of configured "${state.mergeBase}"`);
        return pr.merged ? true : null;
      }, MERGE_TIMEOUT);
    });

    it('original issue is closed', async function close() {
      const hub = loreli.ctx.hub;

      await poll(async function checkClosed() {
        const issue = await hub.issue(TEST_REPO, state.test2Issue.number);
        return issue.state === 'closed' ? true : null;
      }, CLOSE_TIMEOUT);
    });

    it('stall detection shuts down idle agents', async function cleanup() {
      await poll(async function checkAgents() {
        return loreli.ctx.orchestrator.agents.size === 0 ? true : null;
      }, CLEANUP_TIMEOUT);
    });
  });
});
