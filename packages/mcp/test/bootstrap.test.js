/**
 * Bootstrap tool integration tests — real GitHub, no mocks.
 *
 * Exercises the bootstrap tool against the test repository using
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
import { TEST_REPO, skipWithoutToken } from './helpers.js';

describe('bootstrap (real GitHub)', { skip: !process.env.GITHUB_TOKEN && 'GITHUB_TOKEN not set' }, function bootstrapGitHub() {
  let client;
  let loreli;
  let tmpDir;

  before(async function setup() {
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-bs-'));
    loreli = new Loreli({ home: tmpDir });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await loreli.start(st);
    client = new Client({ name: 'bootstrap-test', version: '0.0.0' });
    await client.connect(ct);
  });

  after(async function teardown() {
    if (client) await client.close();
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('initializes a real repository', async function bootstrapReal() {
    const result = await client.callTool({
      name: 'bootstrap',
      arguments: { repo: TEST_REPO, theme: 'pokemon' }
    });
    assert.ok(!result.isError, `Bootstrap failed: ${result.content?.[0]?.text}`);
    const text = result.content[0].text;
    assert.ok(text.includes('Bootstrapped'));
    assert.ok(text.includes(TEST_REPO));
    assert.ok(text.includes('pokemon'));
    assert.ok(loreli.ctx.config);
    assert.ok(loreli.ctx.hub);
    assert.ok(loreli.ctx.repo);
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

  it('is idempotent on re-run', async function idempotent() {
    const result = await client.callTool({
      name: 'bootstrap',
      arguments: { repo: TEST_REPO, theme: 'pokemon' }
    });
    assert.ok(!result.isError, `Re-bootstrap failed: ${result.content?.[0]?.text}`);
    assert.ok(result.content[0].text.includes('Bootstrapped'));
  });

  it('is a no-op when server is already hydrated as an agent server', async function agentNoOp() {
    // Simulate agent server hydration: set sessionId on ctx as _hydrate() would
    const originalSessionId = loreli.ctx.sessionId;
    loreli.ctx.sessionId = 'agent-hydrated-session-12345';
    loreli.ctx.agentName = 'megatron-0';

    const result = await client.callTool({
      name: 'bootstrap',
      arguments: { repo: TEST_REPO }
    });

    assert.ok(!result.isError, `Bootstrap should not error: ${result.content?.[0]?.text}`);
    const text = result.content[0].text;
    assert.ok(text.includes('agent server'), 'Should indicate this is an agent server');

    // Session ID should NOT have been overwritten
    assert.equal(loreli.ctx.sessionId, 'agent-hydrated-session-12345',
      'Bootstrap should not overwrite the hydrated session ID');

    // Restore original state for subsequent tests
    loreli.ctx.sessionId = originalSessionId;
    loreli.ctx.agentName = null;
  });

  it('gate returns auto-merge when no reviewers configured', async function gateAutoMerge() {
    const result = await client.callTool({
      name: 'gate',
      arguments: { repo: TEST_REPO, pr: 1 }
    });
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
