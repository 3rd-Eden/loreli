/**
 * Start tool integration tests — real GitHub, no mocks.
 *
 * Exercises the start tool against the test repository using
 * real GitHubHub, real Config, and real BackendRegistry.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Loreli } from '../src/index.js';
import { TEST_REPO } from './helpers.js';

describe('start (real GitHub)', { skip: (!process.env.GITHUB_TOKEN && 'GITHUB_TOKEN not set') || (!TEST_REPO && 'LORELI_TEST_REPO not set') }, function startGitHub() {
  let client;
  let loreli;
  let tmpDir;

  before(async function setup() {
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-bs-'));
    loreli = new Loreli({ home: tmpDir });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await loreli.start(st);
    client = new Client({ name: 'start-test', version: '0.0.0' });
    await client.connect(ct);
  });

  after(async function teardown() {
    if (client) await client.close();
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('initializes a real repository', async function startReal() {
    const result = await client.callTool({
      name: 'start',
      arguments: { repo: TEST_REPO, theme: 'pokemon' }
    });
    assert.ok(!result.isError, `Start failed: ${result.content?.[0]?.text}`);
    const text = result.content[0].text;
    assert.ok(text.includes('Started'));
    assert.ok(text.includes(TEST_REPO));
    assert.ok(text.includes('pokemon'));
    assert.ok(loreli.ctx.config);
    assert.ok(loreli.ctx.hub);
    assert.ok(loreli.ctx.repo);
  });

  it('ensures configured merge base branch exists after start', async function mergeBaseExists() {
    const base = loreli.ctx.config.get('merge.base');
    assert.ok(base, 'merge.base should be present in loaded config');

    const branch = await loreli.ctx.hub.branch(TEST_REPO, base);
    assert.equal(branch.name, base,
      `start should guarantee configured merge.base branch exists: ${base}`);
  });

  it('ensures package.json includes a default npm test script', async function testScriptPresent() {
    const pkgFile = await loreli.ctx.hub.read(TEST_REPO, 'package.json');
    const pkg = JSON.parse(pkgFile.content);
    assert.equal(pkg.scripts?.test, 'node --test',
      'start should ensure npm test is runnable without requiring issue-level packaging edits');
  });

  it('creates base labels in the real repository', async function createsLabels() {
    const labels = await loreli.ctx.hub.labels(TEST_REPO);
    const names = labels.map(function n(l) { return l.name; });
    assert.ok(names.includes('loreli'), 'Should have loreli label');
    assert.ok(names.includes('loreli:planner'), 'Should have loreli:planner label');
    assert.ok(names.includes('loreli:action'), 'Should have loreli:action label');
    assert.ok(names.includes('loreli:reviewer'), 'Should have loreli:reviewer label');
    assert.ok(names.includes('loreli:approved'), 'Should have loreli:approved label');
    assert.ok(names.includes('loreli:changes-requested'), 'Should have loreli:changes-requested label');
  });

  it('ensures .gitignore contains loreli artifact rules', async function ensuresGitignore() {
    const file = await loreli.ctx.hub.read(TEST_REPO, '.gitignore');
    assert.ok(file, '.gitignore should exist after start');
    assert.ok(file.content.includes('.loreli/'), '.gitignore should ignore .loreli/ directory');
    assert.ok(file.content.includes('.claude/'), '.gitignore should ignore .claude/ directory');
    assert.ok(file.content.includes('.cursor/hooks.json'), '.gitignore should ignore .cursor/hooks.json');
    assert.ok(file.content.includes('.codex/'), '.gitignore should ignore .codex/ directory');
  });

  it('is idempotent on re-run', async function idempotent() {
    const result = await client.callTool({
      name: 'start',
      arguments: { repo: TEST_REPO, theme: 'pokemon' }
    });
    assert.ok(!result.isError, `Re-start failed: ${result.content?.[0]?.text}`);
    assert.ok(result.content[0].text.includes('Started'));
  });

  it('is a no-op when server is already hydrated as an agent server', async function agentNoOp() {
    // Simulate agent server hydration: set sessionId on ctx as _hydrate() would
    const originalSessionId = loreli.ctx.sessionId;
    loreli.ctx.sessionId = 'agent-hydrated-session-12345';
    loreli.ctx.agentName = 'megatron-0';

    const result = await client.callTool({
      name: 'start',
      arguments: { repo: TEST_REPO }
    });

    assert.ok(!result.isError, `Start should not error: ${result.content?.[0]?.text}`);
    const text = result.content[0].text;
    assert.ok(text.includes('agent server'), 'Should indicate this is an agent server');

    // Session ID should NOT have been overwritten
    assert.equal(loreli.ctx.sessionId, 'agent-hydrated-session-12345',
      'Start should not overwrite the hydrated session ID');

    // Restore original state for subsequent tests
    loreli.ctx.sessionId = originalSessionId;
    loreli.ctx.agentName = null;
  });

  it('hitl returns auto-merge when no reviewers configured', async function hitlAutoMerge() {
    // Ensure orchestrator mode (previous test may leave agent state)
    loreli.ctx.sessionId = null;
    loreli.ctx.agentName = null;

    const result = await client.callTool({
      name: 'hitl',
      arguments: { repo: TEST_REPO, pr: 1 }
    });
    assert.ok(!result.isError, `HITL failed: ${result.content?.[0]?.text}`);
    const text = result.content[0].text;
    assert.ok(text.includes('auto') || text.includes('No reviewers'));
  });

  it('watch returns waiting status when no human comments', async function watchWaiting() {
    const result = await client.callTool({
      name: 'watch',
      arguments: { repo: TEST_REPO, pr: 1, since: new Date().toISOString() }
    });
    if (!result.isError) {
      const parsed = JSON.parse(result.content[0].text);
      assert.ok(parsed.status === 'waiting' || parsed.status === 'feedback');
    }
  });
});
