/**
 * Tests for the context resolution engine (loreli/context).
 *
 * Local git tests run unconditionally.
 * GitHub-dependent tests require GITHUB_TOKEN.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { blame, history, resolve, search, chain } from '../src/index.js';
import * as workspace from 'loreli/workspace';

describe('loreli/context', function loreliContext() {
  describe('#blame', function blameMethod() {
    it('returns blame data for a known file and line', async function blameKnown() {
      const result = await blame(workspace, null, null, process.cwd(), 'package.json', 1);
      assert.ok(result, 'should return blame data');
      assert.ok(result.sha, 'should have a commit SHA');
      assert.ok(result.author, 'should have an author');
      assert.ok(result.summary ?? result.date, 'should have summary or date');
    });

    it('rejects for a non-existent file', async function blameNonExistent() {
      await assert.rejects(
        () => blame(workspace, null, null, process.cwd(), 'does-not-exist-xyz.js', 1),
        /no such path|ENOENT|fatal/,
        'should reject for missing file'
      );
    });
  });

  describe('#history', function historyMethod() {
    it('returns log entries for a known file', async function historyKnown() {
      const entries = await history(workspace, null, null, process.cwd(), 'package.json');
      assert.ok(Array.isArray(entries), 'should return an array');
      assert.ok(entries.length > 0, 'should have at least one entry');
      assert.ok(entries[0].sha, 'first entry should have sha');
      assert.ok(entries[0].message, 'first entry should have message');
    });

    it('respects the limit option', async function historyLimit() {
      const entries = await history(workspace, null, null, process.cwd(), 'package.json', { limit: 2 });
      assert.ok(entries.length <= 2, 'should respect limit');
    });

    it('returns empty array for non-existent file', async function historyEmpty() {
      const entries = await history(workspace, null, null, process.cwd(), 'no-such-file-xyz.txt');
      assert.ok(Array.isArray(entries), 'should return an array');
      assert.equal(entries.length, 0, 'should be empty for missing file');
    });
  });

  describe('#resolve', function resolveMethod() {
    it('rejects when hub is null', async function resolveParams() {
      await assert.rejects(
        () => resolve(null, null, 123),
        /TypeError|Cannot read propert/,
        'should reject without hub'
      );
    });
  });

  describe('#search', function searchMethod() {
    it('rejects when hub is null', async function searchParams() {
      await assert.rejects(
        () => search(null, null, 'test'),
        /TypeError|Cannot read propert/,
        'should reject without hub'
      );
    });
  });

  describe('#chain', function chainMethod() {
    it('returns empty array for empty input', async function chainEmpty() {
      const fakeHub = { pull: async () => null, comments: async () => [], reviews: async () => [] };
      const result = await chain(fakeHub, 'owner/repo', []);
      assert.ok(Array.isArray(result), 'should return an array');
      assert.equal(result.length, 0, 'should be empty');
    });
  });
});
