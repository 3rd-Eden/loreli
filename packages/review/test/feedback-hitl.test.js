/**
 * Tests that land() respects feedback.hitl config for per-category
 * HITL escalation on feedback-driven PRs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewWorkflow } from '../src/index.js';

/**
 * Create a minimal orchestrator stub with configurable feedback.hitl.
 *
 * @param {object} opts - Options.
 * @param {boolean|string[]} [opts.feedbackHitl=false] - feedback.hitl config value.
 * @param {boolean} [opts.mergeHitl=false] - merge.hitl config value.
 * @param {string[]} [opts.reviewers=[]] - Human reviewers.
 * @returns {object} Orchestrator-like stub.
 */
function stubOrchestrator(opts = {}) {
  const config = {
    'merge.hitl': opts.mergeHitl ?? false,
    'merge.method': 'squash',
    'feedback.hitl': opts.feedbackHitl ?? false,
    'reviewers': opts.reviewers ?? []
  };
  return {
    cfg: { get: function get(key) { return config[key]; } },
    agents: new Map(),
    backendRegistry: {
      discover: async function discover() {},
      providers: function providers() { return []; }
    },
    activity: function activity() {},
    kill: async function kill() {}
  };
}

/**
 * Create a fake hub that returns configurable PR and issue data.
 *
 * @param {object} opts - Options.
 * @param {string} [opts.prBody=''] - PR body text.
 * @param {string[]} [opts.issueLabels=[]] - Labels on the source issue.
 * @returns {object} Hub-like stub.
 */
function stubHub(opts = {}) {
  let merged = false;
  let hitlCalled = false;
  let hitlPr = null;
  let requestedReviewers = [];

  return {
    merged() { return merged; },
    hitlCalled() { return hitlCalled; },
    hitlPr() { return hitlPr; },
    requestedReviewers() { return requestedReviewers; },
    async reviews(_repo, _num) {
      return [{
        id: 1,
        state: 'APPROVED',
        author: 'reviewer-bot',
        submitted: new Date().toISOString()
      }];
    },
    async read(_repo, num) {
      if (num === 1) {
        return { number: 1, body: opts.prBody ?? '', labels: [] };
      }
      return { number: num, body: '', labels: opts.issueLabels ?? [] };
    },
    async merge(_repo, _num, _opts) { merged = true; },
    async request(_repo, _pr, reviewers) {
      requestedReviewers = reviewers;
      hitlCalled = true;
      hitlPr = _pr;
    },
    async assign() {},
    async comment() {},
    as: function as() { return this; }
  };
}

describe('ReviewWorkflow', function reviewWorkflow() {
  describe('#land feedback HITL', function landFeedbackHitl() {
    it('auto-merges when feedback.hitl is false', async function autoMerge() {
      const orch = stubOrchestrator({ feedbackHitl: false, reviewers: ['human'] });
      const hub = stubHub({ prBody: 'Closes #10', issueLabels: ['loreli:feedback:architecture'] });

      orch.agents.set('action-bot', {
        identity: { name: 'action-bot', provider: 'openai' },
        role: 'action'
      });
      orch.agents.set('review-bot', {
        identity: { name: 'review-bot', provider: 'anthropic' },
        role: 'reviewer'
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, {
        agent: 'action-bot',
        reviewer: 'review-bot',
        rounds: 0,
        dispatchedAt: Date.now()
      });

      await wf.land('owner/repo');

      assert.ok(hub.merged(), 'should auto-merge when feedback.hitl is false');
      assert.ok(!hub.hitlCalled(), 'should not escalate to HITL');
    });

    it('escalates to HITL when feedback.hitl is true and PR is feedback-driven', async function hitlAll() {
      const orch = stubOrchestrator({ feedbackHitl: true, reviewers: ['human'] });
      const hub = stubHub({ prBody: 'Closes #10', issueLabels: ['loreli:feedback:architecture'] });

      orch.agents.set('action-bot', {
        identity: { name: 'action-bot', provider: 'openai' },
        role: 'action'
      });
      orch.agents.set('review-bot', {
        identity: { name: 'review-bot', provider: 'anthropic' },
        role: 'reviewer'
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, {
        agent: 'action-bot',
        reviewer: 'review-bot',
        rounds: 0,
        dispatchedAt: Date.now()
      });

      await wf.land('owner/repo');

      assert.ok(hub.hitlCalled(), 'should escalate to HITL when feedback.hitl is true');
    });

    it('escalates to HITL only for matching categories', async function hitlCategories() {
      const orch = stubOrchestrator({
        feedbackHitl: ['architecture', 'security'],
        reviewers: ['human']
      });
      const hub = stubHub({ prBody: 'Closes #10', issueLabels: ['loreli:feedback:architecture'] });

      orch.agents.set('action-bot', {
        identity: { name: 'action-bot', provider: 'openai' },
        role: 'action'
      });
      orch.agents.set('review-bot', {
        identity: { name: 'review-bot', provider: 'anthropic' },
        role: 'reviewer'
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, {
        agent: 'action-bot',
        reviewer: 'review-bot',
        rounds: 0,
        dispatchedAt: Date.now()
      });

      await wf.land('owner/repo');

      assert.ok(hub.hitlCalled(), 'should escalate architecture feedback to HITL');
    });

    it('auto-merges when category is not in feedback.hitl list', async function hitlNonMatchingCategory() {
      const orch = stubOrchestrator({
        feedbackHitl: ['architecture', 'security'],
        reviewers: ['human']
      });
      const hub = stubHub({ prBody: 'Closes #10', issueLabels: ['loreli:feedback:testing'] });

      orch.agents.set('action-bot', {
        identity: { name: 'action-bot', provider: 'openai' },
        role: 'action'
      });
      orch.agents.set('review-bot', {
        identity: { name: 'review-bot', provider: 'anthropic' },
        role: 'reviewer'
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, {
        agent: 'action-bot',
        reviewer: 'review-bot',
        rounds: 0,
        dispatchedAt: Date.now()
      });

      await wf.land('owner/repo');

      assert.ok(hub.merged(), 'should auto-merge testing feedback when only architecture/security are HITL-gated');
      assert.ok(!hub.hitlCalled(), 'should not escalate testing feedback');
    });

    it('merge.hitl takes precedence over feedback.hitl false', async function mergeHitlPrecedence() {
      const orch = stubOrchestrator({
        mergeHitl: true,
        feedbackHitl: false,
        reviewers: ['human']
      });
      const hub = stubHub({ prBody: 'Closes #10', issueLabels: [] });

      orch.agents.set('action-bot', {
        identity: { name: 'action-bot', provider: 'openai' },
        role: 'action'
      });
      orch.agents.set('review-bot', {
        identity: { name: 'review-bot', provider: 'anthropic' },
        role: 'reviewer'
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, {
        agent: 'action-bot',
        reviewer: 'review-bot',
        rounds: 0,
        dispatchedAt: Date.now()
      });

      await wf.land('owner/repo');

      assert.ok(hub.hitlCalled(), 'merge.hitl: true should force HITL regardless of feedback.hitl');
    });

    it('does not fetch issue when feedback.hitl is false', async function noFetchWhenDisabled() {
      let readCount = 0;
      const orch = stubOrchestrator({ feedbackHitl: false, reviewers: ['human'] });

      const hub = stubHub({ prBody: 'Closes #10', issueLabels: ['loreli:feedback:architecture'] });
      const origRead = hub.read.bind(hub);
      hub.read = async function countedRead(repo, num) {
        readCount++;
        return origRead(repo, num);
      };

      orch.agents.set('action-bot', {
        identity: { name: 'action-bot', provider: 'openai' },
        role: 'action'
      });
      orch.agents.set('review-bot', {
        identity: { name: 'review-bot', provider: 'anthropic' },
        role: 'reviewer'
      });

      const wf = new ReviewWorkflow(orch, hub);
      wf._watched.set(1, {
        agent: 'action-bot',
        reviewer: 'review-bot',
        rounds: 0,
        dispatchedAt: Date.now()
      });

      await wf.land('owner/repo');

      assert.equal(readCount, 0, 'should not call hub.read when feedback.hitl is false');
    });
  });
});
