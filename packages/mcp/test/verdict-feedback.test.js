/**
 * Tests that plan/verdict with changes-requested posts a loreli:feedback
 * marker on the discussion, classifying the verdict comment.
 */
import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Storage } from 'loreli/session';
import { mark, has, parse } from 'loreli/marker';

const TEST_REPO = 'test-owner/test-repo';

describe('plan verdict feedback classification', function verdictFeedback() {
  let tools;
  let tmpDir;
  let storage;

  before(async function loadTools() {
    const { allTools } = await import('../src/tools/index.js');
    tools = allTools();
  });

  beforeEach(async function setup() {
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-verdict-feedback-'));
    storage = new Storage({ home: tmpDir });
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('embeds loreli:feedback marker in the verdict comment for changes-requested', async function feedbackMarker() {
    const posted = [];
    const backendRegistry = {
      async oneshot() {
        return '{"category":"testing","confidence":0.82}';
      }
    };
    const hub = {
      discussion: async () => ({
        id: 'D_99', number: 99, title: 'Test Plan',
        body: 'Plan content',
        comments: [
          { id: 'c1', body: `${mark('review-claim', { agent: 'ratchet-0' })}\nClaimed.`, author: 'test' }
        ]
      }),
      as: () => ({
        discussionComment: async (_id, body) => { posted.push({ body }); }
      }),
      applyDiscussionLabels: async () => {}
    };

    const sid = `verdict-feedback-${Date.now()}`;
    await storage.init(sid);
    await storage.save(sid, 'ratchet-0', {
      identity: { name: 'ratchet-0', character: 'ratchet', instance: 0, provider: 'openai', faction: 'autobots', model: 'test', theme: 'transformers' },
      role: 'reviewer', repo: TEST_REPO,
      task: { type: 'review_discussion', discussion: 99, discussionId: 'D_99' }
    });

    const ctx = { hub, storage, sessionId: sid, agentName: 'ratchet-0', backendRegistry };
    const result = await tools.plan.exec(
      {
        action: 'verdict',
        decision: 'changes-requested',
        comment: 'The naming convention should follow camelCase for consistency and the test coverage is insufficient'
      },
      ctx
    );

    assert.ok(!result.isError, `verdict should succeed: ${result.content?.[0]?.text}`);

    assert.equal(posted.length, 1,
      'changes-requested should not post a second marker-only discussion comment');

    const marker = posted.find(function hasFeedback(p) { return has(p.body, 'feedback'); });
    assert.ok(marker, 'a loreli:feedback marker should be embedded in the verdict discussion comment');
    assert.ok(marker.body.includes('camelCase'),
      'verdict discussion comment should still include visible reviewer feedback text');

    const data = parse(marker.body, 'feedback');
    assert.ok(data.category, 'marker should have a category');
    assert.equal(data.source, 'plan', 'marker should have source=plan');
    assert.ok(data.provider, 'marker should have a provider');
    assert.ok(data.confidence, 'marker should have a confidence');
  });

  it('does not post feedback marker when verdict is approved', async function noMarkerOnApproval() {
    const posted = [];
    const backendRegistry = {
      async oneshot() {
        return '{"category":"testing","confidence":0.82}';
      }
    };
    const hub = {
      discussion: async () => ({
        id: 'D_99', number: 99, title: 'Test Plan',
        body: 'Plan content',
        comments: [
          { id: 'c1', body: `${mark('review-claim', { agent: 'ratchet-0' })}\nClaimed.`, author: 'test' }
        ]
      }),
      as: () => ({
        discussionComment: async (_id, body) => { posted.push({ body }); }
      }),
      applyDiscussionLabels: async () => {}
    };

    const sid = `verdict-feedback-approve-${Date.now()}`;
    await storage.init(sid);
    await storage.save(sid, 'ratchet-0', {
      identity: { name: 'ratchet-0', character: 'ratchet', instance: 0, provider: 'openai', faction: 'autobots', model: 'test', theme: 'transformers' },
      role: 'reviewer', repo: TEST_REPO,
      task: { type: 'review_discussion', discussion: 99, discussionId: 'D_99' }
    });

    const ctx = { hub, storage, sessionId: sid, agentName: 'ratchet-0', backendRegistry };
    await tools.plan.exec(
      { action: 'verdict', decision: 'approved', comment: 'Looks good.' },
      ctx
    );

    const marker = posted.find(function hasFeedback(p) { return has(p.body, 'feedback'); });
    assert.ok(!marker, 'no feedback marker should be posted for approved verdicts');
  });
});
