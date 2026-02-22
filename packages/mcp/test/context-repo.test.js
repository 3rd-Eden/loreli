import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { repoOf, select } from '../src/tools/repo.js';

describe('context repo fallback', function contextRepoFallback() {
  it('returns ctx.repo when already set', function fromCtx() {
    const ctx = { repo: 'owner/from-ctx' };
    assert.equal(repoOf(ctx), 'owner/from-ctx');
  });

  it('falls back to ctx.config.get("repo") and hydrates ctx.repo', function fromConfig() {
    const ctx = {
      repo: null,
      config: {
        get(path) {
          if (path === 'repo') return 'owner/from-config';
          return undefined;
        }
      }
    };

    assert.equal(repoOf(ctx), 'owner/from-config');
    assert.equal(ctx.repo, 'owner/from-config');
  });

  it('returns null when neither ctx.repo nor config repo are set', function missing() {
    const ctx = { repo: null, config: { get() { return undefined; } } };
    assert.equal(repoOf(ctx), null);
  });

  it('select prefers explicit argument and hydrates ctx.repo', function selectArg() {
    const ctx = { repo: null, config: { get() { return 'owner/from-config'; } } };
    assert.equal(select('owner/from-arg', ctx), 'owner/from-arg');
    assert.equal(ctx.repo, 'owner/from-arg');
  });

  it('throws when config repo is invalid', function invalidConfigRepo() {
    const ctx = { repo: null, config: { get() { return 'invalid-repo'; } } };
    assert.throws(
      function invalid() { repoOf(ctx); },
      /Invalid repository format/
    );
  });
});
