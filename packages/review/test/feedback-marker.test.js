/**
 * Tests that forward() posts loreli:feedback markers when review
 * feedback is classified with positive confidence.
 *
 * This is a regression test — the marker was never posted because
 * forward() called this.hub.comment() without scoping via .as().
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ReviewWorkflow } from '../src/index.js';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { Config } from 'loreli/config';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { has } from 'loreli/marker';
import {
  createAgent, skipWithoutBackends,
  resetTestSession, killTestSession
} from 'loreli/test-utils';

describe('ReviewWorkflow', { concurrency: 1 }, function feedbackSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;
  let config;

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-feedback-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
    config = new Config();
    config.merge({ review: { skipRiskAssessment: true } });
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
    await killTestSession();
  });

  describe('#forward', function forwardSuite() {
    it('posts loreli:feedback marker when review is classified', async function feedbackMarkerPosted(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const reviewer = await createAgent(backends, registry, 'reviewer', 'anthropic');

      const posted = [];
      const hub = {
        reviews: async () => [{
          id: 1,
          state: 'CHANGES_REQUESTED',
          author: reviewer.identity.name,
          body: 'The naming convention should follow camelCase for consistency',
          submitted: new Date().toISOString()
        }],
        as() {
          return {
            comment: async function comment(_repo, _number, body) {
              posted.push({ body });
            }
          };
        }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      orch.clientIdentity = { name: 'test-client', signature: () => '' };

      await orch.spawn(action);
      await orch.spawn(reviewer);

      const workflow = new ReviewWorkflow(orch, hub);
      workflow._watched = new Map([[55, {
        agent: action.identity.name,
        reviewer: reviewer.identity.name,
        rounds: 0
      }]]);

      await workflow.forward('owner/repo');

      assert.ok(posted.length > 0, 'feedback marker comment should have been posted');
      const marker = posted.find(function hasFeedback(p) { return has(p.body, 'feedback'); });
      assert.ok(marker, 'posted comment should contain a loreli:feedback marker');
      const visible = marker.body.replace(/<!--[\s\S]*?-->/g, '').trim();
      assert.ok(visible.length > 0,
        'feedback marker comment should contain visible themed text, not marker-only content');

      await orch.kill(action.identity.name);
      await orch.kill(reviewer.identity.name);
    });
  });
});
