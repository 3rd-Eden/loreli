/**
 * Real LLM end-to-end cross-provider test.
 *
 * Proves the core value proposition: Claude (Anthropic) creates work,
 * Codex (OpenAI) reviews it adversarially. Two different providers,
 * two different models, real GitHub artifacts.
 *
 * Prerequisites:
 *   - `claude` CLI on PATH (Anthropic)
 *   - `codex` CLI on PATH (OpenAI)
 *   - GITHUB_TOKEN set with repo access
 *   - tmux available
 *   - LORELI_E2E=1 to opt in (real API costs)
 *
 * This test is gated behind LORELI_E2E because it:
 *   - Consumes real API tokens from both providers
 *   - Takes 3-5 minutes to complete
 *   - Creates real GitHub issues, branches, and PRs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Tmux } from 'loreli/tmux';
import { Config } from 'loreli/config';
import {
  createHub, resetTestSession, killTestSession,
  Cleanup, TEST_REPO, testIdentity, ensureTestLabels
} from './helpers.js';

/**
 * Gate: all prerequisites must be met.
 *
 * @returns {string|false} Skip reason, or false if all clear.
 */
function gate() {
  if (!process.env.LORELI_E2E) return 'LORELI_E2E not set — opt in with LORELI_E2E=1';
  if (!process.env.GITHUB_TOKEN) return 'GITHUB_TOKEN not set';
  if (!Tmux.available()) return 'tmux not available';
  return false;
}

const skip = gate();

describe('End-to-end (cross-provider)', { skip, timeout: 600000 }, function e2e() {
  let hub;
  let registry;
  let backends;
  let storage;
  let config;
  let orch;
  let cleanup;

  before(async function setup() {
    await resetTestSession();

    hub = createHub();
    registry = new Registry();
    backends = new BackendRegistry();
    storage = new Storage({ home: '/tmp/loreli-e2e' });
    config = new Config();
    cleanup = new Cleanup(hub, TEST_REPO);

    await backends.discover();

    // Both providers must be available for cross-provider E2E
    if (!backends.has('claude')) {
      throw new Error('claude CLI not available — cannot run cross-provider E2E');
    }
    if (!backends.has('codex')) {
      throw new Error('codex CLI not available — cannot run cross-provider E2E');
    }

    await ensureTestLabels(hub, TEST_REPO);

    orch = new Orchestrator({
      hub,
      identityRegistry: registry,
      backendRegistry: backends,
      storage,
      config
    });
  });

  after(async function teardown() {
    if (orch) {
      orch.stopMonitor();
      orch.unwatch();
      for (const name of [...orch.agents.keys()]) {
        try { await orch.kill(name); } catch { /* best-effort */ }
      }
    }
    if (cleanup) await cleanup.flush();
    await killTestSession();
  });

  it('Claude creates PR, Codex reviews it', async function crossProviderCycle() {
    const testStart = new Date();

    // ── Phase 1: Create a simple issue ──────────────────────
    // Easy enough for an LLM to solve quickly: create one file.
    const sh = hub.as(testIdentity(), 'action');
    const issue = await sh.open(TEST_REPO, {
      title: `E2E cross-provider ${Date.now()}`,
      body: [
        'Create a file called `e2e-proof.md` in the repository root.',
        'The file should contain exactly: "Loreli E2E passed"',
        'That is the entire task. Create the file and open a PR.'
      ].join('\n'),
      labels: ['loreli']
    });
    cleanup.issues.push(issue.number);

    // ── Phase 2: Spawn Claude action agent ──────────────────
    // Only the action agent is pre-spawned. The reviewer will be
    // auto-enlisted by work() via the cross-provider pairing logic
    // in enlist(), which selects the opposing provider's backend.
    const actionCwd = await mkdtemp(join(tmpdir(), 'loreli-e2e-action-'));
    const action = backends.create('claude', {
      identity: registry.acquire('transformers', 'anthropic'),
      role: 'action',
      cwd: actionCwd,
      model: 'fast',
      session: 'loreli-test'
    });

    await orch.spawn(action);

    // ── Phase 3: Dispatch work ──────────────────────────────
    // work() claims the issue, renders the action prompt, and sends
    // it to Claude. It also auto-enlists an opposing-provider reviewer
    // via enlist() → factory.create('openai', 'reviewer') → creates opposing agent.
    const assignments = await orch.work(TEST_REPO);

    // Verify orchestrator assigned our issue
    const match = assignments.find(function forIssue(a) {
      return a.issue === issue.number;
    });
    assert.ok(match, `Issue #${issue.number} should be assigned`);
    assert.equal(match.agent, action.identity.name,
      'Claude should be the action agent');

    // Verify cross-provider pairing: reviewer must exist and be from
    // a different provider than the action agent.
    assert.ok(match.reviewer, 'A reviewer should have been auto-enlisted');
    const reviewerAgent = orch.agents.get(match.reviewer);
    assert.ok(reviewerAgent, 'Reviewer agent should be registered');
    assert.notEqual(action.identity.provider, reviewerAgent.identity.provider,
      'Action and reviewer must be from different providers');

    // ── Phase 4: Wait for Claude to create a PR ─────────────
    // Claude (Anthropic) is now working in the tmux pane.
    // Poll GitHub until a PR appears matching the agent's branch prefix.
    let pr = null;
    const prDeadline = Date.now() + 300000; // 5 minutes
    while (Date.now() < prDeadline && !pr) {
      const prs = await hub.pulls(TEST_REPO, { state: 'open' });
      pr = prs.find(function owns(p) {
        return p.head.startsWith(action.identity.name + '/');
      });
      if (!pr) {
        await new Promise(function wait(r) { setTimeout(r, 15000); });
      }
    }
    assert.ok(pr, 'Claude (Anthropic) should have created a PR');
    cleanup.prs.push(pr.number);

    // ── Phase 5: Scan detects PR, dispatches Codex reviewer ─
    // scan() finds the new PR, matches it to the Claude action agent,
    // and dispatches the opposing-provider reviewer with the full
    // review prompt (including PR files and context).
    const dispatched = await orch.scan(TEST_REPO);
    assert.ok(dispatched.length >= 1, 'scan() should have dispatched a reviewer');
    assert.ok(orch._watched?.has(pr.number), 'PR should be tracked');

    // The dispatched reviewer should be from the opposing provider
    const dispatchedReviewer = orch.agents.get(dispatched[0].reviewer);
    assert.ok(dispatchedReviewer, 'Dispatched reviewer should exist');
    assert.notEqual(dispatchedReviewer.identity.provider, action.identity.provider,
      'Dispatched reviewer must be from opposing provider');

    // ── Phase 6: Wait for Codex to post a review ────────────
    // Codex (OpenAI) is running its one-shot review command.
    // Poll GitHub for a review on the PR.
    let review = null;
    const reviewDeadline = Date.now() + 300000; // 5 minutes
    while (Date.now() < reviewDeadline && !review) {
      const reviews = await hub.reviews(TEST_REPO, pr.number);
      review = reviews.find(function fresh(r) {
        return new Date(r.submitted) > testStart;
      });
      if (!review) {
        await new Promise(function wait(r) { setTimeout(r, 15000); });
      }
    }
    assert.ok(review, 'Codex (OpenAI) should have posted a review');
    assert.ok(review.body?.length > 0 || review.state === 'APPROVED',
      'Review should have content or be an approval');

    // ── Phase 7: Final verification ─────────────────────────
    // The complete cross-provider chain is proven:
    //   1. Claude (Anthropic) claimed an issue and created a PR
    //   2. The orchestrator detected the PR via scan()
    //   3. The orchestrator dispatched an opposing-provider reviewer
    //   4. Codex (OpenAI) reviewed the PR
    //   5. Two different providers, adversarial review, real artifacts
    assert.notEqual(action.identity.provider, dispatchedReviewer.identity.provider,
      'Final verification: providers must differ');
  });
});
