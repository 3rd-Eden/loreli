import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { BaseHub, GitHubHub, hub } from '../src/index.js';

/**
 * Test repository for integration tests. This must exist and be
 * accessible with the GITHUB_TOKEN in the environment.
 *
 * Override via LORELI_TEST_REPO env var.
 */
const TEST_REPO = process.env.LORELI_TEST_REPO ?? 'akazemier-godaddy/loreli-agents';

describe('loreli/hub', function loreliHub() {
  describe('BaseHub', function baseHub() {
    it('is a class that can be extended', function isExtendable() {
      class TestHub extends BaseHub {
        async issues() { return []; }
      }
      const h = new TestHub();
      assert.ok(h instanceof BaseHub);
    });

    it('defines all required abstract methods', function hasAbstractMethods() {
      const methods = [
        'issues', 'issue', 'open', 'comment', 'comments',
        'pulls', 'pull', 'propose', 'merge', 'files',
        'review', 'reviews', 'annotate',
        'read', 'write', 'tree',
        'repo', 'branch', 'fork',
        'label', 'labels', 'ensure',
        'board', 'drafts', 'draft', 'promote', 'archive',
        'claim', 'claimant', 'signoff',
        'assign', 'request', 'pending',
        'discover', 'scaffold'
      ];

      const h = new BaseHub();
      for (const method of methods) {
        assert.equal(typeof h[method], 'function', `Missing method: ${method}`);
      }
    });

    it('all abstract methods throw "not implemented"', async function allThrow() {
      const h = new BaseHub();
      const methods = [
        ['issues', ['r']],
        ['issue', ['r', 1]],
        ['open', ['r', {}]],
        ['comment', ['r', 1, 'x']],
        ['comments', ['r', 1]],
        ['pulls', ['r']],
        ['pull', ['r', 1]],
        ['propose', ['r', {}]],
        ['merge', ['r', 1]],
        ['files', ['r', 1]],
        ['review', ['r', 1, {}]],
        ['reviews', ['r', 1]],
        ['annotate', ['r', 1, {}]],
        ['read', ['r', 'p']],
        ['write', ['r', 'p', {}]],
        ['tree', ['r']],
        ['repo', ['r']],
        ['branch', ['r', 'main']],
        ['fork', ['r', {}]],
        ['label', ['r', 1, []]],
        ['labels', ['r']],
        ['ensure', ['r', []]],
        ['board', ['r', 't']],
        ['drafts', ['b']],
        ['draft', ['b', {}]],
        ['promote', ['b', 'd']],
        ['archive', ['b', 'i']],
        ['claim', ['r', 1, {}]],
        ['claimant', ['r', 1]],
        ['signoff', ['r', 1, {}]],
        ['assign', ['r', 1, []]],
        ['request', ['r', 1, []]],
        ['pending', ['r', 1, '2026-01-01']],
        ['discover', ['r']],
        ['scaffold', ['r', []]]
      ];

      for (const [name, args] of methods) {
        await assert.rejects(
          () => h[name](...args),
          { message: /not implemented/ },
          `${name} should throw "not implemented"`
        );
      }
    });
  });

  describe('GitHubHub', function gitHubHub() {
    it('is a subclass of BaseHub', function isSubclass() {
      const h = new GitHubHub({ token: 'test' });
      assert.ok(h instanceof BaseHub);
      assert.ok(h instanceof GitHubHub);
    });

    it('exposes all BaseHub methods', function hasMethods() {
      const h = new GitHubHub({ token: 'test' });
      const methods = [
        'issues', 'issue', 'open', 'comment', 'comments',
        'pulls', 'pull', 'propose', 'merge', 'files',
        'review', 'reviews', 'annotate',
        'read', 'write', 'tree',
        'repo', 'branch', 'fork',
        'label', 'labels', 'ensure',
        'board', 'drafts', 'draft', 'promote', 'archive',
        'claim', 'claimant', 'signoff',
        'assign', 'request', 'pending',
        'discover', 'scaffold'
      ];

      for (const method of methods) {
        assert.equal(typeof h[method], 'function', `Missing method: ${method}`);
      }
    });

    it('stores the octokit client internally', function hasClient() {
      const h = new GitHubHub({ token: 'test-token' });
      assert.ok(h.client);
    });

    it('parses owner/repo strings correctly', function parsesRepo() {
      const h = new GitHubHub({ token: 'test' });
      const [owner, repo] = h.parse('godaddy/loreli');
      assert.equal(owner, 'godaddy');
      assert.equal(repo, 'loreli');
    });

    // Project methods use GraphQL and need a real token — they are
    // exercised in the integration suite below.
  });

  // ──────────────────────────────────────────────────────────
  // Real GitHub API integration tests
  // Tests against akazemier-godaddy/loreli-agents
  // Skips gracefully when GITHUB_TOKEN is absent.
  // ──────────────────────────────────────────────────────────

  describe('GitHubHub integration', function gitHubIntegration() {
    let h;

    before(function setup(t) {
      if (!process.env.GITHUB_TOKEN) {
        t.skip('GITHUB_TOKEN not set — skipping integration tests');
        return;
      }
      h = new GitHubHub({ token: process.env.GITHUB_TOKEN });
    });

    describe('#repo', function repoTests() {
      it('returns repo metadata', async function repoMeta() {
        const info = await h.repo(TEST_REPO);
        assert.equal(info.name, TEST_REPO);
        assert.equal(typeof info.default_branch, 'string');
        assert.equal(typeof info.private, 'boolean');
        assert.ok(info.url.includes('github.com'));
      });
    });

    describe('#branch', function branchTests() {
      it('returns branch info for main', async function mainBranch() {
        const info = await h.repo(TEST_REPO);
        const br = await h.branch(TEST_REPO, info.default_branch);
        assert.equal(br.name, info.default_branch);
        assert.equal(typeof br.sha, 'string');
        assert.ok(br.sha.length >= 7);
      });
    });

    describe('#tree', function treeTests() {
      it('lists root directory contents', async function rootTree() {
        const entries = await h.tree(TEST_REPO);
        assert.ok(Array.isArray(entries));
        assert.ok(entries.length > 0);
        assert.ok(entries[0].name);
        assert.ok(entries[0].path);
      });
    });

    describe('#read', function readTests() {
      it('reads a known file (README.md)', async function readFile() {
        const result = await h.read(TEST_REPO, 'README.md');
        assert.ok(result.content);
        assert.equal(result.name, 'README.md');
        assert.equal(typeof result.sha, 'string');
      });

      it('reads a directory and returns array of entries', async function readDir() {
        // Read a known directory path (root) — returns file entries
        const entries = await h.tree(TEST_REPO);
        assert.ok(Array.isArray(entries));
        assert.ok(entries.some(function isReadme(e) { return e.name === 'README.md'; }));
      });

      it('throws for nonexistent file', async function readNotFound() {
        await assert.rejects(
          () => h.read(TEST_REPO, 'nonexistent-file-12345.txt'),
          function isApiError(err) { return err.status === 404; }
        );
      });
    });

    describe('#issues', function issuesTests() {
      it('lists issues as normalized objects', async function listIssues() {
        const issues = await h.issues(TEST_REPO, { state: 'all' });
        assert.ok(Array.isArray(issues));
        // Each issue should have normalized shape
        if (issues.length > 0) {
          const first = issues[0];
          assert.equal(typeof first.number, 'number');
          assert.equal(typeof first.title, 'string');
          assert.equal(typeof first.state, 'string');
          assert.equal(typeof first.author, 'string');
          assert.ok(Array.isArray(first.labels));
        }
      });
    });

    describe('#pulls', function pullsTests() {
      it('lists pull requests as normalized objects', async function listPulls() {
        const pulls = await h.pulls(TEST_REPO, { state: 'all' });
        assert.ok(Array.isArray(pulls));
        if (pulls.length > 0) {
          const first = pulls[0];
          assert.equal(typeof first.number, 'number');
          assert.equal(typeof first.title, 'string');
          assert.equal(typeof first.head, 'string');
          assert.equal(typeof first.base, 'string');
        }
      });
    });

    describe('#discover', function discoverTests() {
      it('returns a template map with known keys', async function discoverTemplates() {
        const templates = await h.discover(TEST_REPO);
        assert.ok(templates);
        assert.ok(Object.hasOwn(templates, 'pr'));
        assert.ok(Object.hasOwn(templates, 'issue'));
        assert.ok(Object.hasOwn(templates, 'codeowners'));
        assert.ok(Object.hasOwn(templates, 'contributing'));
        assert.ok(Object.hasOwn(templates, 'config'));
      });
    });

    describe('#write and #read roundtrip', function writeReadTests() {
      it('writes a file and reads it back', async function writeRead() {
        const path = `test-artifacts/integration-test-${Date.now()}.txt`;
        const content = `Integration test at ${new Date().toISOString()}`;

        const written = await h.write(TEST_REPO, path, {
          content,
          message: 'test: integration test artifact'
        });
        assert.ok(written.sha);
        assert.ok(written.path.includes('integration-test'));

        // Small delay so GitHub settles the commit before reading
        await new Promise(function wait(r) { setTimeout(r, 1000); });

        const readBack = await h.read(TEST_REPO, path);
        assert.equal(readBack.content.trim(), content);
      });

      it('updates an existing file (write with existing sha)', async function updateFile() {
        const path = `test-artifacts/update-test-${Date.now()}.txt`;
        const original = 'original content';
        const updated = 'updated content';

        const first = await h.write(TEST_REPO, path, { content: original, message: 'test: create for update test' });
        assert.ok(first.sha);

        // Small delay so GitHub settles the first commit
        await new Promise(function wait(r) { setTimeout(r, 1000); });

        const second = await h.write(TEST_REPO, path, { content: updated, message: 'test: update test' });
        assert.ok(second.sha);
        assert.notEqual(second.sha, first.sha, 'SHA should change after update');
      });
    });

    describe('#comment and #comments', function commentTests() {
      let testIssueNumber;

      before(async function createIssue() {
        // Create a test issue to comment on
        const issue = await h.open(TEST_REPO, {
          title: `Integration test issue ${Date.now()}`,
          body: 'Created by hub integration test'
        });
        testIssueNumber = issue.number;
      });

      it('posts a comment and retrieves it', async function postComment() {
        const comment = await h.comment(TEST_REPO, testIssueNumber, 'Hello from integration test');
        assert.ok(comment.id);
        assert.equal(comment.body, 'Hello from integration test');

        const all = await h.comments(TEST_REPO, testIssueNumber);
        assert.ok(all.some(function isOurs(c) { return c.body === 'Hello from integration test'; }));
      });
    });

    describe('#claim and #claimant', function claimTests() {
      let claimIssueNumber;

      before(async function createIssue() {
        const issue = await h.open(TEST_REPO, {
          title: `Claim test issue ${Date.now()}`,
          body: 'Created for claim test'
        });
        claimIssueNumber = issue.number;
      });

      it('claims an issue and finds the claimant', async function claimAndFind() {
        await h.claim(TEST_REPO, claimIssueNumber, { name: 'optimus-0' });
        const who = await h.claimant(TEST_REPO, claimIssueNumber);
        assert.equal(typeof who, 'string');
        assert.ok(who.length > 0);
      });
    });

    describe('#signoff', function signoffTests() {
      let signoffIssueNumber;

      before(async function createIssue() {
        const issue = await h.open(TEST_REPO, {
          title: `Signoff test issue ${Date.now()}`,
          body: 'Created for signoff test'
        });
        signoffIssueNumber = issue.number;
      });

      it('posts a signoff comment', async function postSignoff() {
        const comment = await h.signoff(TEST_REPO, signoffIssueNumber, { name: 'megatron-0' });
        assert.ok(comment.body.includes('Approved'));
      });
    });

    describe('#pending', function pendingTests() {
      let pendingIssueNumber;
      let gateTimestamp;

      before(async function createIssue() {
        const issue = await h.open(TEST_REPO, {
          title: `Pending test issue ${Date.now()}`,
          body: 'Created for pending test'
        });
        pendingIssueNumber = issue.number;
        // Post a comment, then record the gate timestamp after it
        await h.comment(TEST_REPO, pendingIssueNumber, 'Before gate');
        // Use the comment's created_at as the gate boundary
        const comments = await h.comments(TEST_REPO, pendingIssueNumber);
        gateTimestamp = comments[comments.length - 1].created;
      });

      it('filters comments by timestamp', async function filtersComments() {
        // Small delay to ensure GitHub server-side timestamp separation
        await new Promise(function wait(r) { setTimeout(r, 1500); });

        // Post after the gate timestamp
        await h.comment(TEST_REPO, pendingIssueNumber, 'After gate');

        const pending = await h.pending(TEST_REPO, pendingIssueNumber, gateTimestamp);
        assert.ok(pending.length >= 1);
        assert.ok(pending.some(function isAfter(c) { return c.body === 'After gate'; }));
      });
    });

    describe('#issue (single)', function singleIssueTests() {
      it('retrieves a single issue by number', async function getIssue() {
        const issue = await h.open(TEST_REPO, {
          title: `Single issue test ${Date.now()}`,
          body: 'Testing single issue retrieval'
        });
        const fetched = await h.issue(TEST_REPO, issue.number);
        assert.equal(fetched.number, issue.number);
        assert.ok(fetched.title.includes('Single issue test'));
      });
    });

    describe('#open', function openTests() {
      it('creates a new issue with labels', async function openWithLabels() {
        const issue = await h.open(TEST_REPO, {
          title: `Open test ${Date.now()}`,
          body: 'Testing issue creation',
          labels: ['test']
        });
        assert.equal(typeof issue.number, 'number');
        assert.ok(issue.title.includes('Open test'));
      });
    });

    describe('#pull request lifecycle', function prLifecycle() {
      let prNumber;
      let branchName;

      before(async function createPR() {
        branchName = `test-branch-${Date.now()}`;
        // Create a branch from the default branch
        const repoInfo = await h.repo(TEST_REPO);
        await h.fork(TEST_REPO, { name: branchName });
        // Write a file to the new branch
        await h.write(TEST_REPO, `test-artifacts/pr-test-${Date.now()}.md`, {
          content: '# PR Test',
          message: 'test: add file for PR test',
          branch: branchName
        });
        // Open a PR
        const pr = await h.propose(TEST_REPO, {
          title: `Test PR ${Date.now()}`,
          body: 'Integration test PR',
          head: branchName,
          base: repoInfo.default_branch
        });
        prNumber = pr.number;
      });

      it('pull retrieves the PR', async function getPull() {
        const pr = await h.pull(TEST_REPO, prNumber);
        assert.equal(pr.number, prNumber);
        assert.equal(pr.head, branchName);
      });

      it('files lists changed files', async function listFiles() {
        const files = await h.files(TEST_REPO, prNumber);
        assert.ok(Array.isArray(files));
        assert.ok(files.length > 0);
        assert.ok(files[0].filename);
        assert.equal(typeof files[0].additions, 'number');
      });

      it('review posts a review comment', async function postReview() {
        const rev = await h.review(TEST_REPO, prNumber, {
          body: 'Looks good from integration test',
          event: 'COMMENT'
        });
        assert.ok(rev.id);
        assert.equal(rev.state, 'COMMENTED');
      });

      it('reviews lists reviews on PR', async function listReviews() {
        const revs = await h.reviews(TEST_REPO, prNumber);
        assert.ok(Array.isArray(revs));
        assert.ok(revs.length > 0);
        assert.ok(revs[0].id);
      });
    });

    describe('#fork (branch creation)', function forkTests() {
      it('creates a branch from default', async function forkDefault() {
        const name = `fork-test-${Date.now()}`;
        const result = await h.fork(TEST_REPO, { name });
        assert.equal(result.name, name);
        assert.equal(typeof result.sha, 'string');
      });
    });

    describe('#scaffold', function scaffoldTests() {
      it('scaffolds multiple files to the repo', async function scaffoldFiles() {
        const files = [
          { path: `test-artifacts/scaffold-a-${Date.now()}.md`, content: '# Scaffold A' },
          { path: `test-artifacts/scaffold-b-${Date.now()}.md`, content: '# Scaffold B' }
        ];
        // Should not throw
        await h.scaffold(TEST_REPO, files);
        // Verify first file exists
        const readBack = await h.read(TEST_REPO, files[0].path);
        assert.ok(readBack.content.includes('Scaffold A'));
      });
    });

    describe('#labels and #ensure', function labelsTests() {
      it('lists existing labels in the repo', async function listLabels() {
        const list = await h.labels(TEST_REPO);
        assert.ok(Array.isArray(list));
        // Each label should have name, color, description
        if (list.length) {
          assert.equal(typeof list[0].name, 'string');
          assert.equal(typeof list[0].color, 'string');
        }
      });

      it('ensure creates missing labels idempotently', async function ensureLabels() {
        const unique = `test-label-${Date.now()}`;
        const required = [{ name: unique, color: 'ededed', description: 'Integration test label' }];

        const created = await h.ensure(TEST_REPO, required);
        assert.ok(created.includes(unique));

        // Second call should not re-create
        const again = await h.ensure(TEST_REPO, required);
        assert.equal(again.length, 0, 'Should not recreate existing label');
      });

      it('label applies labels to an issue', async function labelIssue() {
        const issue = await h.open(TEST_REPO, {
          title: `Label test ${Date.now()}`,
          body: 'Testing label application'
        });
        const labelName = `label-apply-${Date.now()}`;
        await h.ensure(TEST_REPO, [{ name: labelName, color: 'c0ffee' }]);
        await h.label(TEST_REPO, issue.number, [labelName]);

        const fetched = await h.issue(TEST_REPO, issue.number);
        assert.ok(fetched.labels.includes(labelName), 'Issue should have the applied label');
      });
    });

    describe('#projects V2 (GraphQL)', function projectsV2() {
      // Use a stable board name so the same board is reused across runs
      const BOARD_NAME = 'Loreli Integration Tests';
      let boardId;

      it('board creates or retrieves a project board', async function boardTest() {
        const board = await h.board(TEST_REPO, BOARD_NAME);
        assert.ok(board.id, 'Board should have an ID');
        assert.equal(board.title, BOARD_NAME);
        boardId = board.id;
      });

      it('board returns the same board on repeated calls', async function boardIdempotent() {
        if (!boardId) return;
        const again = await h.board(TEST_REPO, BOARD_NAME);
        assert.equal(again.id, boardId, 'Should return the same board ID');
      });

      it('draft creates a draft issue on the board', async function draftTest() {
        if (!boardId) return;
        const result = await h.draft(boardId, {
          title: `Draft task ${Date.now()}`,
          body: 'Integration test draft'
        });
        assert.ok(result.id, 'Draft should have an ID');
      });

      it('drafts lists draft issues on the board', async function draftsTest() {
        if (!boardId) return;
        // Create a fresh draft first to guarantee at least one exists
        const created = await h.draft(boardId, { title: `List test ${Date.now()}`, body: 'test' });
        assert.ok(created.id, 'Draft creation should return an ID');

        // Small delay for eventual consistency
        await new Promise(function wait(r) { setTimeout(r, 2000); });

        const list = await h.drafts(boardId);
        assert.ok(Array.isArray(list));
        assert.ok(list.length >= 1, 'Should have at least one draft');
        assert.ok(list[0].title);
        assert.ok(list[0].id);
      });

      it('promote converts a draft to a real issue', async function promoteTest() {
        if (!boardId) return;

        // Create a fresh draft to promote
        const draft = await h.draft(boardId, {
          title: `Promote test ${Date.now()}`,
          body: 'This draft will become a real issue'
        });

        // Delay for eventual consistency so the draft appears in the listing
        await new Promise(function wait(r) { setTimeout(r, 4000); });

        const result = await h.promote(boardId, draft.id, TEST_REPO);
        assert.ok(result.number, 'Should have an issue number');
        assert.ok(result.title.includes('Promote test'));

        // Verify it's a real issue
        const issue = await h.issue(TEST_REPO, result.number);
        assert.equal(issue.number, result.number);
      });

      it('archive archives an item on the board', async function archiveTest() {
        if (!boardId) return;

        // Create a fresh draft to archive
        const draft = await h.draft(boardId, {
          title: `Archive test ${Date.now()}`,
          body: 'This draft will be archived'
        });

        const result = await h.archive(boardId, draft.id);
        assert.ok(result.id, 'Should return the archived item ID');
      });
    });

    describe('#assign and #request', function assignRequestTests() {
      it('assign adds assignees to an issue', async function assignTest() {
        const issue = await h.open(TEST_REPO, {
          title: `Assign test ${Date.now()}`,
          body: 'Testing assignment'
        });
        // This should not throw — we assign ourselves
        await h.assign(TEST_REPO, issue.number, ['akazemier-godaddy']);
      });
    });

    describe('#merge', function mergeTests() {
      it('merge method is callable', function mergeCallable() {
        assert.equal(typeof h.merge, 'function');
      });
    });

    describe('#annotate', function annotateTests() {
      it('annotate method is callable', function annotateCallable() {
        assert.equal(typeof h.annotate, 'function');
      });
    });
  });

  describe('#hub factory', function hubFactory() {
    it('returns a GitHubHub when GITHUB_TOKEN is set', function createsGitHub() {
      const h = hub({ provider: 'github', token: 'test-token' });
      assert.ok(h instanceof GitHubHub);
    });

    it('throws when no token is available', function throwsNoToken() {
      const saved = process.env.GITHUB_TOKEN;
      delete process.env.GITHUB_TOKEN;
      try {
        assert.throws(
          () => hub({ provider: 'github' }),
          { message: /token/ }
        );
      } finally {
        if (saved) process.env.GITHUB_TOKEN = saved;
      }
    });

    it('accepts explicit provider option', function explicitProvider() {
      const h = hub({ provider: 'github', token: 'abc' });
      assert.ok(h instanceof GitHubHub);
    });

    it('throws for unknown provider', function unknownProvider() {
      assert.throws(
        () => hub({ provider: 'bitbucket', token: 'abc' }),
        { message: /Unknown hub provider/ }
      );
    });

    it('auto-detects github from GITHUB_TOKEN env', function autoDetects() {
      const saved = process.env.GITHUB_TOKEN;
      process.env.GITHUB_TOKEN = 'test-auto';
      try {
        const h = hub();
        assert.ok(h instanceof GitHubHub);
      } finally {
        if (saved) process.env.GITHUB_TOKEN = saved;
        else delete process.env.GITHUB_TOKEN;
      }
    });

    it('resolves token from config instance when provided', function configToken() {
      const saved = process.env.GITHUB_TOKEN;
      delete process.env.GITHUB_TOKEN;
      try {
        const config = { get(path) { return path === 'github.token' ? 'ghp_from_config' : undefined; } };
        const h = hub({ config });
        assert.ok(h instanceof GitHubHub);
      } finally {
        if (saved) process.env.GITHUB_TOKEN = saved;
      }
    });

    it('prefers explicit token over config', function explicitOverConfig() {
      const config = { get(path) { return path === 'github.token' ? 'ghp_config' : undefined; } };
      const h = hub({ token: 'ghp_explicit', config });
      assert.ok(h instanceof GitHubHub);
    });

    it('falls back to env when config returns undefined', function configFallsBack() {
      const saved = process.env.GITHUB_TOKEN;
      process.env.GITHUB_TOKEN = 'ghp_env_fallback';
      try {
        const config = { get() { return undefined; } };
        const h = hub({ config });
        assert.ok(h instanceof GitHubHub);
      } finally {
        if (saved) process.env.GITHUB_TOKEN = saved;
        else delete process.env.GITHUB_TOKEN;
      }
    });

    it('throws when config and env both have no token', function configAndEnvEmpty() {
      const saved = process.env.GITHUB_TOKEN;
      delete process.env.GITHUB_TOKEN;
      try {
        const config = { get() { return undefined; } };
        assert.throws(
          () => hub({ config }),
          { message: /token/ }
        );
      } finally {
        if (saved) process.env.GITHUB_TOKEN = saved;
      }
    });
  });

  describe('normalized return shapes', function normalizedShapes() {
    it('normalize converts GitHub issue to standard shape', function normalizesIssue() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 1, title: 'Test', body: 'Description', state: 'open',
        user: { login: 'test-user' },
        html_url: 'https://github.com/owner/repo/issues/1',
        labels: [{ name: 'bug' }],
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z'
      };
      const result = normalize.issue(raw);
      assert.equal(result.number, 1);
      assert.equal(result.title, 'Test');
      assert.equal(result.body, 'Description');
      assert.equal(result.state, 'open');
      assert.equal(result.author, 'test-user');
      assert.deepEqual(result.labels, ['bug']);
    });

    it('normalize handles null body and missing user on issue', function normalizesIssueNulls() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 2, title: 'Null', body: null, state: 'closed',
        user: null, html_url: '', labels: [],
        created_at: '', updated_at: ''
      };
      const result = normalize.issue(raw);
      assert.equal(result.body, '');
      assert.equal(result.author, '');
      assert.deepEqual(result.labels, []);
    });

    it('normalize handles string labels', function normalizesStringLabels() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 3, title: 'X', body: '', state: 'open',
        user: { login: 'u' }, html_url: '',
        labels: ['enhancement', 'priority'],
        created_at: '', updated_at: ''
      };
      const result = normalize.issue(raw);
      assert.deepEqual(result.labels, ['enhancement', 'priority']);
    });

    it('normalize converts GitHub PR to standard shape', function normalizesPr() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 5, title: 'Feature', body: 'Changes', state: 'open',
        user: { login: 'dev' },
        html_url: 'https://github.com/owner/repo/pull/5',
        head: { ref: 'feature-branch' }, base: { ref: 'main' },
        labels: [{ name: 'loreli' }, { name: 'provider:anthropic' }],
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z'
      };
      const result = normalize.pull(raw);
      assert.equal(result.number, 5);
      assert.equal(result.head, 'feature-branch');
      assert.equal(result.base, 'main');
      assert.equal(result.author, 'dev');
      assert.deepEqual(result.labels, ['loreli', 'provider:anthropic'], 'Should normalize PR labels');
    });

    it('normalize handles null PR fields', function normalizesPrNulls() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 6, title: '', body: null, state: 'closed',
        user: null, html_url: '', head: null, base: null,
        created_at: '', updated_at: ''
      };
      const result = normalize.pull(raw);
      assert.equal(result.body, '');
      assert.equal(result.author, '');
      assert.equal(result.head, '');
      assert.equal(result.base, '');
    });

    it('normalize converts comment to standard shape', function normalizesComment() {
      const { normalize } = GitHubHub;
      const raw = { id: 100, body: 'Nice work', user: { login: 'reviewer' }, created_at: '2026-01-01' };
      const result = normalize.comment(raw);
      assert.equal(result.id, 100);
      assert.equal(result.body, 'Nice work');
      assert.equal(result.author, 'reviewer');
    });

    it('normalize handles null comment fields', function normalizesCommentNulls() {
      const { normalize } = GitHubHub;
      const raw = { id: 200, body: null, user: null, created_at: '' };
      const result = normalize.comment(raw);
      assert.equal(result.body, '');
      assert.equal(result.author, '');
    });

    it('normalize converts review to standard shape', function normalizesReview() {
      const { normalize } = GitHubHub;
      const raw = { id: 300, body: 'LGTM', state: 'APPROVED', user: { login: 'rev' }, submitted_at: '2026-01-01' };
      const result = normalize.review(raw);
      assert.equal(result.id, 300);
      assert.equal(result.state, 'APPROVED');
      assert.equal(result.author, 'rev');
    });

    it('normalize handles null review fields', function normalizesReviewNulls() {
      const { normalize } = GitHubHub;
      const raw = { id: 400, body: null, state: 'PENDING', user: null, submitted_at: '' };
      const result = normalize.review(raw);
      assert.equal(result.body, '');
      assert.equal(result.author, '');
    });
  });

  describe('Rate Limits', function rateLimits() {
    it('rates() returns initial null state before any API call', function ratesInitial() {
      const h = new GitHubHub({ token: 'ghp_test' });
      const rl = h.rates();
      assert.equal(rl.remaining, null);
      assert.equal(rl.limit, null);
      assert.equal(rl.used, null);
      assert.equal(rl.reset, null);
      assert.equal(rl.ratio, null);
    });

    it('_updateRateLimit parses headers into rateLimit state', function updatesParsesHeaders() {
      const h = new GitHubHub({ token: 'ghp_test' });
      h._updateRateLimit({
        'x-ratelimit-remaining': '4500',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-used': '500',
        'x-ratelimit-reset': '1700000000'
      });

      assert.equal(h.rateLimit.remaining, 4500);
      assert.equal(h.rateLimit.limit, 5000);
      assert.equal(h.rateLimit.used, 500);
      assert.equal(h.rateLimit.reset, 1700000000);
    });

    it('rates() returns formatted state after _updateRateLimit', function ratesFormatted() {
      const h = new GitHubHub({ token: 'ghp_test' });
      h._updateRateLimit({
        'x-ratelimit-remaining': '4000',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-used': '1000',
        'x-ratelimit-reset': '1700000000'
      });

      const rl = h.rates();
      assert.equal(rl.remaining, 4000);
      assert.equal(rl.limit, 5000);
      assert.equal(rl.used, 1000);
      assert.equal(rl.ratio, 0.8);
      assert.ok(rl.reset.includes('2023'));
    });

    it('fires onRateLimitWarning when ratio drops below 20%', function warnsLowLimit() {
      const h = new GitHubHub({ token: 'ghp_test' });
      const warnings = [];

      h.onRateLimitWarning = function capture(info) {
        warnings.push(info);
      };

      // Above threshold — no warning
      h._updateRateLimit({
        'x-ratelimit-remaining': '2000',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-used': '3000',
        'x-ratelimit-reset': '1700000000'
      });
      assert.equal(warnings.length, 0);

      // Below threshold — warning
      h._updateRateLimit({
        'x-ratelimit-remaining': '500',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-used': '4500',
        'x-ratelimit-reset': '1700000000'
      });
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].remaining, 500);
      assert.equal(warnings[0].limit, 5000);
    });

    it('does not fire warning when no callback is set', function noWarningWithoutCallback() {
      const h = new GitHubHub({ token: 'ghp_test' });
      // Should not throw even with low rate limit and no callback
      h._updateRateLimit({
        'x-ratelimit-remaining': '10',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-used': '4990',
        'x-ratelimit-reset': '1700000000'
      });
      assert.equal(h.rateLimit.remaining, 10);
    });

    it('handles NaN header values gracefully', function handlesNaN() {
      const h = new GitHubHub({ token: 'ghp_test' });
      h._updateRateLimit({
        'x-ratelimit-remaining': 'not-a-number',
        'x-ratelimit-limit': '',
        'x-ratelimit-used': undefined
      });

      assert.equal(h.rateLimit.remaining, null);
      assert.equal(h.rateLimit.limit, null);
    });

    it('BaseHub.rates() returns null defaults', function baseRates() {
      const b = new BaseHub();
      const rl = b.rates();
      assert.equal(rl.remaining, null);
      assert.equal(rl.limit, null);
      assert.equal(rl.ratio, null);
    });

    it('populates rate limit after a real API call', async function realApiRateLimit() {
      if (!process.env.GITHUB_TOKEN) return;

      const h = new GitHubHub({ token: process.env.GITHUB_TOKEN });

      // Rate limit should be null before any call
      assert.equal(h.rateLimit.remaining, null);

      // Make a real API call
      await h.repo(TEST_REPO);

      // After any API call, rate limit headers should have been captured
      assert.notEqual(h.rateLimit.remaining, null);
      assert.notEqual(h.rateLimit.limit, null);
      assert.ok(h.rateLimit.remaining >= 0);
      assert.ok(h.rateLimit.limit > 0);

      // rates() should format properly
      const rl = h.rates();
      assert.ok(typeof rl.ratio === 'number');
      assert.ok(rl.reset !== null);
    });
  });
});
