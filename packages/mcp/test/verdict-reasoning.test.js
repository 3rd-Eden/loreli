/**
 * Regression test: plan verdict must include reasoning in trace block.
 *
 * The plan tool's verdict action called captureTrace() without passing
 * the reasoning parameter, even though reasoning is critical for
 * understanding reviewer decisions. The pr tool already passes reasoning
 * but the plan tool was missing it.
 */
import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Storage } from 'loreli/session';
import { mark, has } from 'loreli/marker';

const TEST_REPO = 'test-owner/test-repo';

describe('plan verdict trace', function planVerdictTrace() {
  let tools;
  let tmpDir;
  let storage;

  before(async function loadTools() {
    const { allTools } = await import('../src/tools/index.js');
    tools = allTools();
  });

  beforeEach(async function setup() {
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-verdict-reasoning-'));
    storage = new Storage({ home: tmpDir });
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('verdict includes reasoning in the trace block when provided', async function verdictReasoning() {
    let commentPosted = null;
    const backendRegistry = {
      async oneshot() {
        return '{"category":"documentation","confidence":0.77}';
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
        discussionComment: async (id, body) => { commentPosted = { id, body }; }
      }),
      applyDiscussionLabels: async () => {}
    };

    const sid = `verdict-reasoning-${Date.now()}`;
    await storage.init(sid);
    await storage.save(sid, 'ratchet-0', {
      identity: { name: 'ratchet-0', character: 'ratchet', instance: 0, provider: 'openai', faction: 'autobots', model: 'test', theme: 'transformers' },
      role: 'reviewer', repo: TEST_REPO,
      task: { type: 'review_discussion', discussion: 99, discussionId: 'D_99' }
    });

    const ctx = { hub, storage, sessionId: sid, agentName: 'ratchet-0', backendRegistry };
    const reasoning = 'The plan lacks concrete acceptance criteria for the edge case handling.';
    const result = await tools.plan.exec(
      { action: 'verdict', decision: 'changes-requested', comment: 'Needs more detail.', reasoning },
      ctx
    );

    assert.ok(!result.isError, `verdict should succeed: ${result.content?.[0]?.text}`);
    assert.ok(commentPosted, 'comment should have been posted');
    assert.ok(has(commentPosted.body, 'trace'),
      'comment should contain a trace block');
    assert.ok(commentPosted.body.includes(reasoning),
      'trace block should include the reasoning text');
  });
});
