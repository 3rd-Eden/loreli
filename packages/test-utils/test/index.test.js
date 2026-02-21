/**
 * Smoke tests for loreli/test-utils exports.
 * The real validation happens transitively in every other package's test suite.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('loreli/test-utils', function testUtils() {
  it('exports TEST_REPO and TEST_SESSION constants', async function constants() {
    const { TEST_REPO, TEST_SESSION } = await import('../src/index.js');
    if (TEST_REPO) assert.ok(TEST_REPO.includes('/'), 'TEST_REPO should be owner/name format');
    else assert.equal(TEST_REPO, undefined);
    assert.equal(typeof TEST_SESSION, 'string');
  });

  it('exports factory functions', async function factories() {
    const mod = await import('../src/index.js');
    assert.equal(typeof mod.testIdentity, 'function');
    assert.equal(typeof mod.ensureTestLabels, 'function');
    assert.equal(typeof mod.agenticSkipReason, 'function');
    assert.equal(typeof mod.skipWithoutToken, 'function');
    assert.equal(typeof mod.skipWithoutBackends, 'function');
    assert.equal(typeof mod.createHub, 'function');
    assert.equal(typeof mod.createConfig, 'function');
    assert.equal(typeof mod.createAgent, 'function');
    assert.equal(typeof mod.createTmpDir, 'function');
    assert.equal(typeof mod.resetTestSession, 'function');
    assert.equal(typeof mod.killTestSession, 'function');
  });

  it('exports Cleanup class', async function cleanup() {
    const { Cleanup } = await import('../src/index.js');
    assert.equal(typeof Cleanup, 'function');
    assert.equal(typeof Cleanup.prototype.flush, 'function');
  });

  it('exports dependency re-exports for convenience', async function deps() {
    const mod = await import('../src/index.js');
    assert.equal(typeof mod.GitHubHub, 'function');
    assert.equal(typeof mod.Config, 'function');
    assert.equal(typeof mod.Identity, 'function');
    assert.equal(typeof mod.Registry, 'function');
    assert.equal(typeof mod.BackendRegistry, 'function');
  });

  it('testIdentity returns an identity with test-runner name', async function identity() {
    const { testIdentity } = await import('../src/index.js');
    const id = testIdentity();
    assert.ok(id.name.startsWith('test-runner'), 'name should start with test-runner');
    assert.equal(id.provider, 'loreli');
  });
});
