/**
 * Refactor tool tests — schema validation, role gating, dedup, and discussion creation.
 *
 * Uses inline hub stubs that conform to the hub API contract.
 * No mocks — stubs are minimal implementations of the real interface.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { Storage, createTmpDir } from 'loreli/test-utils';

describe('refactor tool', function refactorSuite() {
  let exec;
  let tmpDir;
  let storage;

  before(async function loadTool() {
    tmpDir = await createTmpDir('loreli-refactor-');
    storage = new Storage({ home: tmpDir });
    await storage.init('refactor-test');

    const mod = await import('../src/tools/refactor.js');
    exec = mod.default.refactor.exec;
  });

  /**
   * Build a minimal ctx for refactor tool tests.
   *
   * @param {object} [overrides] - Properties to merge into ctx.
   * @returns {object} Execution context.
   */
  function ctx(overrides = {}) {
    return {
      sessionId: 'refactor-test',
      agentName: 'optimus-0',
      storage,
      hub: null,
      ...overrides
    };
  }

  /**
   * Seed agent session data into storage.
   *
   * @param {object} [overrides] - Properties to merge into session data.
   * @returns {Promise<void>}
   */
  async function seed(overrides = {}) {
    await storage.save('refactor-test', 'optimus-0', {
      identity: {
        name: 'optimus-0', character: 'optimus', instance: 0,
        faction: 'autobots', provider: 'openai', model: 'gpt-5', theme: 'transformers'
      },
      role: 'action',
      repo: 'owner/repo',
      claimedIssue: 7,
      ...overrides
    });
  }

  // ── Schema validation ──────────────────────────────────

  describe('#schema-validation', function schemaSuite() {
    it('rejects invalid kind', async function invalidKind() {
      const result = await exec({ kind: 'invalid', title: 'x', description: 'y' }, ctx());
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('Invalid kind'));
    });

    it('rejects empty title', async function emptyTitle() {
      const result = await exec({ kind: 'bug', title: '', description: 'y' }, ctx());
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('title is required'));
    });

    it('rejects whitespace-only title', async function whitespaceTitle() {
      const result = await exec({ kind: 'bug', title: '   ', description: 'y' }, ctx());
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('title is required'));
    });

    it('rejects empty description', async function emptyDescription() {
      const result = await exec({ kind: 'bug', title: 'x', description: '' }, ctx());
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('description is required'));
    });

    it('rejects invalid impact', async function invalidImpact() {
      const result = await exec({ kind: 'bug', title: 'x', description: 'y', impact: 'critical' }, ctx());
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('Invalid impact'));
    });

    it('accepts valid impact values', async function validImpact() {
      await seed();
      for (const impact of ['low', 'medium', 'high']) {
        const result = await exec(
          { kind: 'bug', title: 'x', description: 'y', impact },
          ctx({
            hub: {
              category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
              searchIssues: async () => [],
              discussions: async () => [],
              as: () => ({
                discuss: async () => ({ number: 1, url: 'https://example.com', id: 'd1' })
              })
            }
          })
        );
        assert.equal(result.isError, undefined, `impact "${impact}" should be accepted`);
      }
    });
  });

  // ── File format validation ─────────────────────────────

  describe('#files-validation', function filesSuite() {
    it('accepts plain file paths', async function plainPath() {
      await seed();
      const result = await exec(
        { kind: 'refactor', title: 'x', description: 'y', files: ['src/index.js'] },
        ctx({
          hub: {
            category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
            searchIssues: async () => [],
            discussions: async () => [],
            as: () => ({
              discuss: async () => ({ number: 1, url: 'https://example.com', id: 'd1' })
            })
          }
        })
      );
      assert.equal(result.isError, undefined);
    });

    it('accepts file paths with line range hints', async function lineRange() {
      await seed();
      const result = await exec(
        { kind: 'refactor', title: 'x', description: 'y', files: ['packages/hub/src/github.js#R40-R50'] },
        ctx({
          hub: {
            category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
            searchIssues: async () => [],
            discussions: async () => [],
            as: () => ({
              discuss: async () => ({ number: 1, url: 'https://example.com', id: 'd1' })
            })
          }
        })
      );
      assert.equal(result.isError, undefined);
    });

    it('rejects file paths with spaces', async function spacesInPath() {
      const result = await exec(
        { kind: 'bug', title: 'x', description: 'y', files: ['bad path/file.js'] },
        ctx()
      );
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('Invalid file entry'));
    });

    it('rejects malformed line range', async function malformedRange() {
      const result = await exec(
        { kind: 'bug', title: 'x', description: 'y', files: ['file.js#L40-L50'] },
        ctx()
      );
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('Invalid file entry'));
    });
  });

  // ── Role gating ────────────────────────────────────────

  describe('#role-gating', function roleSuite() {
    it('rejects non-action agents', async function nonAction() {
      await storage.save('refactor-test', 'optimus-0', {
        identity: {
          name: 'optimus-0', character: 'optimus', instance: 0,
          faction: 'autobots', provider: 'openai', model: 'gpt-5', theme: 'transformers'
        },
        role: 'planner',
        repo: 'owner/repo'
      });

      const result = await exec(
        { kind: 'bug', title: 'x', description: 'y' },
        ctx({ hub: {} })
      );
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('restricted to action'));
    });

    it('rejects reviewer agents', async function reviewerBlocked() {
      await storage.save('refactor-test', 'optimus-0', {
        identity: {
          name: 'optimus-0', character: 'optimus', instance: 0,
          faction: 'autobots', provider: 'openai', model: 'gpt-5', theme: 'transformers'
        },
        role: 'reviewer',
        repo: 'owner/repo'
      });

      const result = await exec(
        { kind: 'bug', title: 'x', description: 'y' },
        ctx({ hub: {} })
      );
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('restricted to action'));
    });

    it('rejects calls without agent context', async function noContext() {
      const result = await exec(
        { kind: 'bug', title: 'x', description: 'y' },
        ctx({ sessionId: null, agentName: null, hub: {} })
      );
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('Agent context not available'));
    });
  });

  // ── Dedup ──────────────────────────────────────────────

  describe('#dedup', function dedupSuite() {
    it('returns existing reference when issue search hits', async function issueDedup() {
      await seed();

      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        searchIssues: async () => [
          { number: 42, title: 'Fix broken parser', url: 'https://github.com/owner/repo/issues/42' }
        ],
        discussions: async () => []
      };

      const result = await exec(
        { kind: 'bug', title: 'fix broken parser', description: 'the parser throws on empty input' },
        ctx({ hub })
      );
      assert.equal(result.isError, undefined);
      assert.ok(result.content[0].text.includes('Already tracked'));
      assert.ok(result.content[0].text.includes('#42'));
    });

    it('returns existing reference when discussion scan hits', async function discussionDedup() {
      await seed();

      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        searchIssues: async () => [],
        discussions: async () => [
          {
            number: 10, title: '[refactor] Fix broken parser',
            url: 'https://github.com/owner/repo/discussions/10',
            labels: ['loreli:refactor'], closed: false
          }
        ]
      };

      const result = await exec(
        { kind: 'refactor', title: 'fix broken parser', description: 'the parser throws on empty input' },
        ctx({ hub })
      );
      assert.equal(result.isError, undefined);
      assert.ok(result.content[0].text.includes('Already tracked'));
      assert.ok(result.content[0].text.includes('#10'));
    });

    it('skips closed discussions during dedup', async function closedDiscussion() {
      await seed();

      let created = false;
      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        searchIssues: async () => [],
        discussions: async () => [
          {
            number: 10, title: '[refactor] Fix broken parser',
            url: 'https://github.com/owner/repo/discussions/10',
            labels: ['loreli:refactor'], closed: true
          }
        ],
        as: () => ({
          discuss: async () => {
            created = true;
            return { number: 11, url: 'https://github.com/owner/repo/discussions/11', id: 'd11' };
          }
        })
      };

      const result = await exec(
        { kind: 'refactor', title: 'fix broken parser', description: 'the parser throws on empty input' },
        ctx({ hub })
      );
      assert.ok(created, 'should create new discussion when existing is closed');
      assert.ok(result.content[0].text.includes('#11'));
    });

    it('skips discussions without loreli:refactor label during dedup', async function nonRefactorDiscussion() {
      await seed();

      let created = false;
      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        searchIssues: async () => [],
        discussions: async () => [
          {
            number: 10, title: '[refactor] Fix broken parser',
            url: 'https://github.com/owner/repo/discussions/10',
            labels: ['loreli'], closed: false
          }
        ],
        as: () => ({
          discuss: async () => {
            created = true;
            return { number: 11, url: 'https://github.com/owner/repo/discussions/11', id: 'd11' };
          }
        })
      };

      const result = await exec(
        { kind: 'refactor', title: 'fix broken parser', description: 'the parser throws on empty input' },
        ctx({ hub })
      );
      assert.ok(created, 'should create new discussion when no loreli:refactor label');
    });
  });

  // ── Discussion creation ────────────────────────────────

  describe('#creation', function creationSuite() {
    it('creates a discussion with correct labels and title prefix', async function createDiscussion() {
      await seed();

      let captured = null;
      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        searchIssues: async () => [],
        discussions: async () => [],
        as: (identity, role) => ({
          discuss: async (repo, opts) => {
            captured = { repo, opts, identity: identity.name, role };
            return { number: 5, url: 'https://github.com/owner/repo/discussions/5', id: 'd5' };
          }
        })
      };

      const result = await exec(
        {
          kind: 'debt',
          title: 'Remove deprecated API',
          description: 'The `legacyFetch` function is unused since v3.',
          files: ['src/api.js#R10-R20'],
          impact: 'low'
        },
        ctx({ hub })
      );

      assert.equal(result.isError, undefined);
      assert.ok(result.content[0].text.includes('#5'));
      assert.ok(result.content[0].text.includes('[debt]'));

      assert.ok(captured, 'discuss should be called');
      assert.equal(captured.repo, 'owner/repo');
      assert.ok(captured.opts.title.startsWith('[debt]'));
      assert.ok(captured.opts.title.includes('Remove deprecated API'));
      assert.ok(captured.opts.labels.includes('loreli:refactor'), 'must include loreli:refactor label');
      assert.ok(captured.opts.body.includes('legacyFetch'), 'body must contain description');
      assert.ok(captured.opts.body.includes('src/api.js#R10-R20'), 'body must contain file hints');
      assert.ok(captured.opts.body.includes('#7'), 'body must reference source issue');
    });

    it('defaults impact to medium when not provided', async function defaultImpact() {
      await seed();

      let captured = null;
      const hub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        searchIssues: async () => [],
        discussions: async () => [],
        as: () => ({
          discuss: async (repo, opts) => {
            captured = opts;
            return { number: 5, url: 'https://example.com', id: 'd5' };
          }
        })
      };

      await exec(
        { kind: 'smell', title: 'Tangled imports', description: 'Circular imports in hub package' },
        ctx({ hub })
      );

      assert.ok(captured.body.includes('medium'), 'default impact should be medium');
    });

    it('returns error when hub is not initialized', async function noHub() {
      const result = await exec(
        { kind: 'bug', title: 'x', description: 'y' },
        ctx({ hub: null })
      );
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('Hub not initialized'));
    });
  });
});
