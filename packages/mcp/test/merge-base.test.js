import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureMergeBase } from '../src/tools/start.js';

/**
 * Create a 404-style branch error payload similar to hub failures.
 *
 * @returns {Error & {status: number}}
 */
function notFound() {
  const err = new Error('Branch not found');
  err.status = 404;
  return err;
}

describe('start merge-base provisioning', function mergeBaseSuite() {
  it('retries branch visibility after branch creation race', async function retriesAfterCreateRace() {
    const state = { created: false, postCreateChecks: 0 };

    const hub = {
      async branch(_repo, _name) {
        if (!state.created) throw notFound();
        state.postCreateChecks += 1;
        if (state.postCreateChecks === 1) throw notFound();
        return { name: 'loreli', sha: 'abc123', protected: false };
      },
      async repo(_repo) {
        return { default_branch: 'main' };
      },
      async fork(_repo, _opts) {
        state.created = true;
      }
    };

    const result = await ensureMergeBase(hub, 'owner/repo', 'loreli', {
      retries: 3,
      minDelay: 1,
      maxDelay: 1
    });

    assert.equal(result.created, true, 'merge base should be marked as created');
    assert.equal(result.from, 'main', 'merge base should be provisioned from the default branch');
    assert.equal(state.postCreateChecks, 2,
      'should retry branch visibility check after the first post-create 404');
  });
});
