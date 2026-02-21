/**
 * Regression test: enlist() must persist paneId after spawn.
 *
 * Auto-scaled agents (spawned via enlist -> scale) had paneId: null
 * in session storage because enlist() saved before spawn and never
 * updated afterward. This meant captureTrace() skipped tmux capture
 * for all auto-scaled agents (reviewers, action agents).
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Orchestrator } from '../src/index.js';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import {
  skipWithoutBackends, resetTestSession, killTestSession
} from 'loreli/test-utils';

describe('Orchestrator', { concurrency: 1 }, function orchestratorEnlistSuite() {
  let homeDir;
  let registry;
  let backends;
  let storage;

  before(async function setup() {
    await killTestSession();
    registry = new Registry();
    backends = new BackendRegistry();
    await backends.discover();
  });

  after(async function teardown() {
    await killTestSession();
    if (homeDir) await rm(homeDir, { recursive: true, force: true });
  });

  beforeEach(async function perTest() {
    await resetTestSession();
    homeDir = await mkdtemp(join(tmpdir(), 'loreli-enlist-paneid-'));
    storage = new Storage({ home: homeDir });
  });

  it('enlist persists paneId in session storage after spawn', async function enlistPaneId(t) {
    if (await skipWithoutBackends(t, backends)) return;

    const sessionId = `enlist-paneid-${Date.now()}`;
    await storage.init(sessionId);

    const orch = new Orchestrator({
      hub: null,
      identityRegistry: registry,
      backendRegistry: backends,
      storage
    });
    orch.sessionId = sessionId;
    orch.repo = 'test/repo';

    const cwdDir = await mkdtemp(join(tmpdir(), 'loreli-enlist-cwd-'));
    execFileSync('git', ['init', cwdDir]);
    execFileSync('git', ['-C', cwdDir, 'commit', '--allow-empty', '-m', 'init']);

    try {
      const agent = await orch.enlist('openai', 'action', { cwd: cwdDir });
      const name = agent.identity.name;

      assert.ok(agent.paneId, 'spawned agent should have a paneId');

      const data = await storage.load(sessionId, name);
      assert.ok(data, 'session data should exist for the agent');
      assert.equal(data.paneId, agent.paneId,
        'session storage must have the real paneId after enlist(), not null');

      await orch.kill(name);
    } finally {
      await rm(cwdDir, { recursive: true, force: true });
    }
  });
});
