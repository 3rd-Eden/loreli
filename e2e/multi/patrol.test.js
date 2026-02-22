/**
 * ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 * ┃                        DO NOT MODIFY TO MAKE PASS                    ┃
 * ┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫
 * ┃                                                                      ┃
 * ┃  This test validates the REACTIVE AUTO-SPAWN behavior — agents       ┃
 * ┃  spawn automatically when work appears on GitHub after start.       ┃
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
 * ┃   - Do NOT call add_agent or start_work — patrol is fully reactive. ┃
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
  WORK_TIMEOUT, REVIEW_TIMEOUT, MERGE_TIMEOUT,
  CLOSE_TIMEOUT, CLEANUP_TIMEOUT
} from '../shared/helpers.js';

/**
 * Timeout for the reactor to detect the unclaimed issue and auto-spawn
 * an agent. Accounts for the 60s tick interval plus backend discovery
 * and agent startup time.
 *
 * @type {number}
 */
const SPAWN_TIMEOUT = 5 * 60 * 1000;

const TOPOLOGY_SKIP = await skipForTopology('multi');
if (TOPOLOGY_SKIP) console.log(`[e2e] Skipping multi/patrol.test.js: ${TOPOLOGY_SKIP}`);

describe('E2E: reactive auto-spawn (patrol)', { skip: Boolean(TOPOLOGY_SKIP) }, function patrol() {
  /** @type {import('../shared/helpers.js').Loreli} */
  let loreli;

  /** @type {import('@modelcontextprotocol/sdk/client/index.js').Client} */
  let client;

  /** @type {{ issue: object|null, pr: object|null, mergeBase: string|null }} */
  const state = { issue: null, pr: null, mergeBase: null };

  before(async function init() {
    const result = await setup();
    loreli = result.loreli;
    client = result.client;
  });

  // ── Setup: start only ─────────────────────────────────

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

  // ── Trigger: create issue (simulating a human on github.com) ──

  it('creates an issue with the loreli label (simulating a human)', async function createIssue() {
    const hub = loreli.ctx.hub;
    const identity = loreli.ctx.clientIdentity;

    const issue = await hub.as(identity, 'action').open(TEST_REPO, {
      title: 'Create a patrol-test/hello.js file',
      body: [
        'Create a `patrol-test/hello.js` file that exports a single function.',
        '',
        'The function should be named `greet` and return the string `"hello from patrol"`.',
        '',
        '```js',
        'export function greet() {',
        '  return "hello from patrol";',
        '}',
        '```',
        '',
        'Acceptance criteria:',
        '- The file `patrol-test/hello.js` exists and exports the `greet` function.',
        '- A pull request is created that references this issue.',
        '- The PR has a clear description of what was added.',
        `- The change is merged into the configured \`${state.mergeBase}\` branch.`
      ].join('\n'),
      labels: ['loreli']
    });

    state.issue = issue;
    assert.ok(issue.number, 'created issue should have a number');
  });

  // ── Observe: reactor auto-spawns agent and claims ─────

  it('reactor auto-spawns an action agent (no add_agent call)', async function autoSpawn() {
    await poll(async function checkAgent() {
      const agents = [...loreli.ctx.orchestrator.agents.values()];
      const action = agents.filter(function isAction(a) { return a.role === 'action'; });
      return action.length >= 1 ? true : null;
    }, SPAWN_TIMEOUT);
  });

  it('auto-spawned agent claims the issue via comment', async function claimIssue() {
    const hub = loreli.ctx.hub;

    await poll(async function checkClaim() {
      const comments = await hub.comments(TEST_REPO, state.issue.number);
      return comments.some(function hasClaim(c) {
        return has(c.body, 'claim');
      }) ? true : null;
    }, WORK_TIMEOUT);
  });

  // ── Work cycle: PR -> review -> merge -> close ────────

  it('action agent opens a pull request', async function openPR() {
    const hub = loreli.ctx.hub;

    const pr = await poll(async function checkPR() {
      const open = await hub.pulls(TEST_REPO, { state: 'open' });
      return open.length > 0 ? open[0] : null;
    }, WORK_TIMEOUT);

    state.pr = pr;
    assert.ok(pr.number, 'PR should have a number');
  });

  it('reviewer agent submits a review', async function reviewSubmitted() {
    const hub = loreli.ctx.hub;

    await poll(async function checkReview() {
      const reviews = await hub.reviews(TEST_REPO, state.pr.number);
      return reviews.length > 0 ? true : null;
    }, REVIEW_TIMEOUT);
  });

  it('review cycle reaches approval', async function approval() {
    const hub = loreli.ctx.hub;

    await poll(async function checkApproval() {
      const reviews = await hub.reviews(TEST_REPO, state.pr.number);
      const approved = reviews.some(function isApproved(r) {
        return r.state === 'APPROVED';
      });
      return approved ? true : null;
    }, REVIEW_TIMEOUT);
  });

  it('PR is merged automatically', async function merge() {
    const hub = loreli.ctx.hub;

    await poll(async function checkMerge() {
      const pr = await hub.pull(TEST_REPO, state.pr.number);
      assert.equal(pr.base, state.mergeBase,
        `PR #${pr.number} merged into "${pr.base}" instead of configured "${state.mergeBase}"`);
      return pr.merged ? true : null;
    }, MERGE_TIMEOUT);
  });

  it('original issue is closed', async function close() {
    const hub = loreli.ctx.hub;

    await poll(async function checkClosed() {
      const issue = await hub.issue(TEST_REPO, state.issue.number);
      return issue.state === 'closed' ? true : null;
    }, CLOSE_TIMEOUT);
  });

  // ── Cleanup: agents reaped when no work remains ───────

  it('stall detection shuts down idle agents', async function cleanup() {
    await poll(async function checkAgents() {
      return loreli.ctx.orchestrator.agents.size === 0 ? true : null;
    }, CLEANUP_TIMEOUT);
  });
});
