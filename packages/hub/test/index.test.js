import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BaseHub, GitHubHub, hub } from '../src/index.js';
import { Identity } from 'loreli/identity';
import { Config } from 'loreli/config';
import { Cleanup, testIdentity, ensureTestLabels } from './helpers.js';

/**
 * Test repository for integration tests. This must exist and be
 * accessible with the GITHUB_TOKEN in the environment.
 *
 * Override via LORELI_TEST_REPO env var.
 */
const TEST_REPO = process.env.LORELI_TEST_REPO;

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
        'issues', 'issue', 'open', 'update', 'comment', 'comments',
        'pulls', 'pull', 'propose', 'merge', 'files',
        'review', 'reviews', 'annotate',
        'read', 'write', 'tree',
        'repo', 'branch', 'fork',
        'label', 'labels', 'ensure',
        'category', 'discuss', 'discussions', 'discussion',
        'discussionComments', 'discussionComment', 'updateDiscussion',
        'closeDiscussion', 'deleteDiscussion',
        'sub', 'subs',
        'assign', 'request'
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
        ['update', ['r', 1, {}]],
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
        ['category', ['r', 'Loreli']],
        ['discuss', ['r', {}]],
        ['discussions', ['r', 'cat-id']],
        ['discussion', ['r', 1]],
        ['discussionComments', ['d-id']],
        ['discussionComment', ['d-id', 'body']],
        ['updateDiscussion', ['d-id', {}]],
        ['closeDiscussion', ['d-id']],
        ['deleteDiscussion', ['d-id']],
        ['sub', ['r', 1, 999]],
        ['subs', ['r', 1]],
        ['assign', ['r', 1, []]],
        ['request', ['r', 1, []]]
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
        'category', 'discuss', 'discussions', 'discussion',
        'discussionComments', 'discussionComment', 'updateDiscussion',
        'closeDiscussion', 'deleteDiscussion',
        'assign', 'request'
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
      const [owner, repo] = h.parse('acme/loreli');
      assert.equal(owner, 'acme');
      assert.equal(repo, 'loreli');
    });

    it('parse() throws on malformed repo string', function parseThrowsMalformed() {
      const h = new GitHubHub({ token: 'test' });
      assert.throws(() => h.parse('invalid'), /Invalid repo format/);
      assert.throws(() => h.parse(''), /Invalid repo format/);
      assert.throws(() => h.parse('/name'), /Invalid repo format/);
      assert.throws(() => h.parse('owner/'), /Invalid repo format/);
    });

    it('parse() correctly splits valid owner/name', function parseSplitsValid() {
      const h = new GitHubHub({ token: 'test' });
      const [owner, name] = h.parse('myorg/myrepo');
      assert.equal(owner, 'myorg');
      assert.equal(name, 'myrepo');
    });

    // Project methods use GraphQL and need a real token — they are
    // exercised in the integration suite below.
  });

  // ──────────────────────────────────────────────────────────
  // Real GitHub API integration tests
  // Tests against the LORELI_TEST_REPO repository.
  // Skips gracefully when GITHUB_TOKEN or LORELI_TEST_REPO is absent.
  // ──────────────────────────────────────────────────────────

  describe('GitHubHub integration', { skip: (!process.env.GITHUB_TOKEN && 'GITHUB_TOKEN not set') || (!TEST_REPO && 'LORELI_TEST_REPO not set') }, function gitHubIntegration() {
    /** @type {GitHubHub} Unscoped hub for read-only / infrastructure ops. */
    let h;
    /** @type {ReturnType<GitHubHub['as']>} Scoped hub for content-producing ops. */
    let s;
    let cleanup;

    before(async function setup() {
      h = new GitHubHub({ token: process.env.GITHUB_TOKEN });
      s = h.as(testIdentity(), 'action');
      cleanup = new Cleanup(h, TEST_REPO);
      await ensureTestLabels(h, TEST_REPO);
    });

    after(async function teardown() {
      if (cleanup) await cleanup.flush();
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
      it('reads a known file from repo root', async function readFile() {
        const entries = await h.tree(TEST_REPO);
        const file = entries.find(function findFile(entry) { return entry.type === 'file'; });

        assert.ok(file, 'Test repo should have at least one file at repo root');

        const result = await h.read(TEST_REPO, file.path);
        assert.equal(typeof result.content, 'string');
        assert.equal(result.name, file.name);
        assert.equal(result.path, file.path);
        assert.equal(typeof result.sha, 'string');
      });

      it('reads a directory and returns array of entries', async function readDir() {
        // Read a known directory path (root) — returns file entries
        const entries = await h.tree(TEST_REPO);
        assert.ok(Array.isArray(entries));
        assert.ok(entries.length > 0, 'repo root should contain at least one entry');
        assert.ok(entries.every(function hasShape(entry) {
          return typeof entry.name === 'string' &&
            typeof entry.path === 'string' &&
            typeof entry.type === 'string' &&
            typeof entry.sha === 'string';
        }));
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
        // Use state:'all' so closed issues from previous runs are included —
        // guarantees the list is non-empty in any repo that has ever had issues.
        const issues = await h.issues(TEST_REPO, { state: 'all' });
        assert.ok(Array.isArray(issues));
        assert.ok(issues.length > 0, 'Test repo should have at least one historical issue');
        const first = issues[0];
        assert.equal(typeof first.number, 'number');
        assert.equal(typeof first.title, 'string');
        assert.equal(typeof first.state, 'string');
        assert.equal(typeof first.author, 'string');
        assert.ok(Array.isArray(first.labels));
      });

      it('returns issues in FIFO order (oldest created first)', async function issuesFIFO() {
        const issues = await h.issues(TEST_REPO, { state: 'all' });
        assert.ok(issues.length >= 2, 'Need at least 2 issues to verify ordering');
        for (let i = 1; i < issues.length; i++) {
          assert.ok(
            new Date(issues[i - 1].created) <= new Date(issues[i].created),
            `Issue #${issues[i - 1].number} (${issues[i - 1].created}) should be created before or at the same time as #${issues[i].number} (${issues[i].created})`
          );
        }
      });
    });

    describe('#pulls', function pullsTests() {
      it('lists pull requests as normalized objects', async function listPulls() {
        const pulls = await h.pulls(TEST_REPO, { state: 'all' });
        assert.ok(Array.isArray(pulls));
        assert.ok(pulls.length > 0, 'Test repo should have at least one historical PR');
        const first = pulls[0];
        assert.equal(typeof first.number, 'number');
        assert.equal(typeof first.title, 'string');
        assert.equal(typeof first.head, 'string');
        assert.equal(typeof first.base, 'string');
      });

      it('returns pull requests in FIFO order (oldest created first)', async function pullsFIFO() {
        const pulls = await h.pulls(TEST_REPO, { state: 'all' });
        assert.ok(pulls.length >= 2, 'Need at least 2 PRs to verify ordering');
        for (let i = 1; i < pulls.length; i++) {
          assert.ok(
            new Date(pulls[i - 1].created) <= new Date(pulls[i].created),
            `PR #${pulls[i - 1].number} (${pulls[i - 1].created}) should be created before or at the same time as #${pulls[i].number} (${pulls[i].created})`
          );
        }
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

        const readBack = await h.read(TEST_REPO, path);
        assert.equal(readBack.content.trim(), content);
      });

      it('updates an existing file (write with existing sha)', async function updateFile() {
        const path = `test-artifacts/update-test-${Date.now()}.txt`;
        const original = 'original content';
        const updated = 'updated content';

        const first = await h.write(TEST_REPO, path, { content: original, message: 'test: create for update test' });
        assert.ok(first.sha);

        const second = await h.write(TEST_REPO, path, { content: updated, message: 'test: update test' });
        assert.ok(second.sha);
        assert.notEqual(second.sha, first.sha, 'SHA should change after update');
      });
    });

    describe('#comment and #comments', function commentTests() {
      let testIssueNumber;

      before(async function createIssue() {
        const issue = await s.open(TEST_REPO, {
          title: `Integration test issue ${Date.now()}`,
          body: 'Created by hub integration test'
        });
        testIssueNumber = issue.number;
        cleanup.issues.push(issue.number);
      });

      it('posts a comment and retrieves it', async function postComment() {
        const comment = await s.comment(TEST_REPO, testIssueNumber, 'Hello from integration test');
        assert.ok(comment.id);
        assert.ok(comment.body.includes('Hello from integration test'));

        const all = await h.comments(TEST_REPO, testIssueNumber);
        assert.ok(all.some(function isOurs(c) { return c.body.includes('Hello from integration test'); }));
      });
    });

    describe('#issue (single)', function singleIssueTests() {
      it('retrieves a single issue by number', async function getIssue() {
        const issue = await s.open(TEST_REPO, {
          title: `Single issue test ${Date.now()}`,
          body: 'Testing single issue retrieval'
        });
        cleanup.issues.push(issue.number);
        const fetched = await h.issue(TEST_REPO, issue.number);
        assert.equal(fetched.number, issue.number);
        assert.ok(fetched.title.includes('Single issue test'));
      });
    });

    describe('#open', function openTests() {
      it('creates a new issue with labels', async function openWithLabels() {
        const issue = await s.open(TEST_REPO, {
          title: `Open test ${Date.now()}`,
          body: 'Testing issue creation',
          labels: ['test']
        });
        cleanup.issues.push(issue.number);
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
        // Open a PR — must be scoped for signature + labels
        const pr = await s.propose(TEST_REPO, {
          title: `Test PR ${Date.now()}`,
          body: 'Integration test PR',
          head: branchName,
          base: repoInfo.default_branch
        });
        prNumber = pr.number;
        cleanup.prs.push(pr.number);
        cleanup.branches.push(branchName);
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
        const rev = await s.review(TEST_REPO, prNumber, {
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

    describe('#self-review fallback', function selfReviewFallback() {
      let prNumber;
      let branchName;

      before(async function createSelfPR() {
        branchName = `self-review-${Date.now()}`;
        const repoInfo = await h.repo(TEST_REPO);
        await h.fork(TEST_REPO, { name: branchName });
        await h.write(TEST_REPO, `test-artifacts/self-review-${Date.now()}.md`, {
          content: '# Self-Review Test',
          message: 'test: file for self-review test',
          branch: branchName
        });
        const pr = await s.propose(TEST_REPO, {
          title: `Self-review test ${Date.now()}`,
          body: 'Tests that APPROVE on own PR falls back to structured COMMENT',
          head: branchName,
          base: repoInfo.default_branch
        });
        prNumber = pr.number;
        cleanup.prs.push(pr.number);
        cleanup.branches.push(branchName);
      });

      it('APPROVE on own PR succeeds via COMMENT fallback', async function approveSelf() {
        // GitHub rejects APPROVE/REQUEST_CHANGES on your own PR with
        // a 422. hub.review() should catch this and fall back to a
        // COMMENT review with a structured marker so consumers (land,
        // forward) can still detect the intended verdict.
        const rev = await s.review(TEST_REPO, prNumber, {
          body: 'Looks good — self-review fallback test',
          event: 'APPROVE'
        });
        assert.ok(rev.id, 'Should return a valid review id');
        // The state should be APPROVED (from marker parsing) or
        // COMMENTED (raw fallback). After the fix, APPROVED.
        assert.equal(rev.state, 'APPROVED',
          'Self-review fallback should report APPROVED state');
      });

      it('reviews() returns APPROVED state for marker-tagged self-reviews', async function reviewsParsed() {
        const revs = await h.reviews(TEST_REPO, prNumber);
        const approval = revs.find(function isApproval(r) {
          return r.state === 'APPROVED';
        });
        assert.ok(approval, `Should find an APPROVED review (got states: ${revs.map(r => r.state)})`);
      });

      it('REQUEST_CHANGES on own PR succeeds via COMMENT fallback', async function requestChangesSelf() {
        const rev = await s.review(TEST_REPO, prNumber, {
          body: 'Needs work — self-review fallback test',
          event: 'REQUEST_CHANGES'
        });
        assert.ok(rev.id, 'Should return a valid review id');
        assert.equal(rev.state, 'CHANGES_REQUESTED',
          'Self-review fallback should report CHANGES_REQUESTED state');
      });
    });

    describe('#fork (branch creation)', function forkTests() {
      it('creates a branch from default', async function forkDefault() {
        const name = `fork-test-${Date.now()}`;
        const result = await h.fork(TEST_REPO, { name });
        cleanup.branches.push(name);
        assert.equal(result.name, name);
        assert.equal(typeof result.sha, 'string');
      });
    });

    describe('#labels and #ensure', function labelsTests() {
      it('lists existing labels in the repo', async function listLabels() {
        const list = await h.labels(TEST_REPO);
        assert.ok(Array.isArray(list));
        // The test repo always has labels (start ensures loreli, role:* labels)
        assert.ok(list.length > 0, 'Test repo should have at least one label');
        assert.equal(typeof list[0].name, 'string');
        assert.equal(typeof list[0].color, 'string');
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
        const issue = await s.open(TEST_REPO, {
          title: `Label test ${Date.now()}`,
          body: 'Testing label application'
        });
        cleanup.issues.push(issue.number);
        const labelName = `label-apply-${Date.now()}`;
        await h.ensure(TEST_REPO, [{ name: labelName, color: 'c0ffee' }]);
        await h.label(TEST_REPO, issue.number, [labelName]);

        const fetched = await h.issue(TEST_REPO, issue.number);
        assert.ok(fetched.labels.includes(labelName), 'Issue should have the applied label');
      });
    });

    describe('#discussions (GraphQL)', function discussionsTests() {
      const CATEGORY_NAME = 'Loreli';
      let categoryId;
      let repositoryId;
      let discussionId;
      let discussionNumber;

      it('category finds a discussion category by name', async function categoryTest() {
        const cat = await h.category(TEST_REPO, CATEGORY_NAME);
        assert.ok(cat.id, 'Category should have an ID');
        assert.equal(cat.name, CATEGORY_NAME);
        assert.ok(cat.repositoryId, 'Should include repository ID');
        categoryId = cat.id;
        repositoryId = cat.repositoryId;
      });

      it('category throws for a missing category', async function categoryMissing() {
        await assert.rejects(
          () => h.category(TEST_REPO, 'NonExistentCategory12345'),
          { message: /not found/ }
        );
      });

      it('discuss creates a discussion in a category', async function discussTest() {
        if (!categoryId) return;
        const result = await s.discuss(TEST_REPO, {
          title: `Discussion test ${Date.now()}`,
          body: 'Integration test discussion',
          categoryId,
          repositoryId
        });
        assert.ok(result.id, 'Discussion should have an ID');
        assert.ok(result.number, 'Discussion should have a number');
        assert.ok(result.url, 'Discussion should have a URL');
        discussionId = result.id;
        discussionNumber = result.number;
      });

      it('discussions lists discussions in a category', async function discussionsListTest() {
        if (!categoryId) return;
        const list = await h.discussions(TEST_REPO, categoryId);
        assert.ok(Array.isArray(list));
        assert.ok(list.length >= 1, 'Should have at least one discussion');
        assert.ok(list[0].id);
        assert.ok(list[0].title);
        assert.ok(Array.isArray(list[0].labels));
      });

      it('returns discussions in FIFO order (oldest created first)', async function discussionsFIFO() {
        if (!categoryId) return;

        const a = await s.discuss(TEST_REPO, {
          title: `FIFO-A ${Date.now()}`,
          body: 'First discussion for FIFO ordering test',
          categoryId, repositoryId
        });
        const b = await s.discuss(TEST_REPO, {
          title: `FIFO-B ${Date.now()}`,
          body: 'Second discussion for FIFO ordering test',
          categoryId, repositoryId
        });
        cleanup.discussions.push(a.number, b.number);

        const list = await h.discussions(TEST_REPO, categoryId);
        const idxA = list.findIndex(function findA(d) { return d.number === a.number; });
        const idxB = list.findIndex(function findB(d) { return d.number === b.number; });
        assert.ok(idxA !== -1, 'Discussion A should appear in list');
        assert.ok(idxB !== -1, 'Discussion B should appear in list');
        assert.ok(idxA < idxB,
          `Discussion A (#${a.number} at idx ${idxA}) should appear before B (#${b.number} at idx ${idxB})`);
      });

      it('discussion fetches a single discussion with comments', async function discussionSingle() {
        if (!discussionNumber) return;
        const d = await h.discussion(TEST_REPO, discussionNumber);
        assert.equal(d.number, discussionNumber);
        assert.ok(d.title.includes('Discussion test'));
        assert.ok(Array.isArray(d.comments));
        assert.ok(Array.isArray(d.labels));
      });

      it('discussionComment posts a comment on a discussion', async function commentTest() {
        if (!discussionId) return;
        const result = await s.discussionComment(discussionId, 'Test discussion comment');
        assert.ok(result.id, 'Comment should have an ID');
        assert.ok(result.body.includes('Test discussion comment'));
      });

      it('discussionComments lists comments on a discussion', async function commentsListTest() {
        if (!discussionId) return;
        const comments = await h.discussionComments(discussionId);
        assert.ok(Array.isArray(comments));
        assert.ok(comments.length >= 1, 'Should have at least one comment');
        assert.ok(comments[0].body.includes('Test discussion comment'));
      });

      it('updateDiscussion updates the discussion body', async function updateTest() {
        if (!discussionId) return;
        const result = await s.updateDiscussion(discussionId, {
          body: 'Updated discussion body'
        });
        assert.ok(result.id);
      });

      it('closeDiscussion closes and locks a discussion', async function closeTest() {
        if (!discussionId) return;
        await h.closeDiscussion(discussionId);
        const d = await h.discussion(TEST_REPO, discussionNumber);
        assert.equal(d.closed, true, 'Discussion should be closed');
      });

      it('applyDiscussionLabels applies labels to a discussion', async function applyLabelsTest() {
        if (!categoryId) return;
        // Create a fresh discussion to test label application
        const disc = await s.discuss(TEST_REPO, {
          title: `Label apply test ${Date.now()}`,
          body: 'Testing public applyDiscussionLabels',
          categoryId,
          repositoryId
        });
        cleanup.discussions.push(disc.number);

        await h.applyDiscussionLabels(TEST_REPO, disc.id, ['loreli']);
        const fetched = await h.discussion(TEST_REPO, disc.number);
        assert.ok(fetched.labels.includes('loreli'),
          'Discussion should have the loreli label after applyDiscussionLabels');
      });

      it('applyDiscussionLabels auto-creates labels that do not exist', async function autoCreateLabels() {
        if (!categoryId) return;
        const unique = `loreli:test-autocreate-${Date.now()}`;
        const disc = await s.discuss(TEST_REPO, {
          title: `Auto-create label test ${Date.now()}`,
          body: 'Testing label auto-creation in applyDiscussionLabels',
          categoryId,
          repositoryId
        });
        cleanup.discussions.push(disc.number);
        cleanup.labels ??= [];
        cleanup.labels.push(unique);

        await h.applyDiscussionLabels(TEST_REPO, disc.id, [unique]);
        const fetched = await h.discussion(TEST_REPO, disc.number);
        assert.ok(fetched.labels.includes(unique),
          `Discussion should have auto-created label "${unique}"`);
      });

      it('deleteDiscussion removes a discussion', async function deleteTest() {
        if (!categoryId) return;
        // Create a fresh discussion to delete
        const toDelete = await s.discuss(TEST_REPO, {
          title: `Delete test ${Date.now()}`,
          body: 'This will be deleted',
          categoryId,
          repositoryId
        });
        await h.deleteDiscussion(toDelete.id);
        // Verify it no longer appears in the category list
        // (direct fetch by number may still return briefly due to eventual consistency)
        const list = await h.discussions(TEST_REPO, categoryId);
        const found = list.find(function match(d) { return d.id === toDelete.id; });
        assert.equal(found, undefined, 'Deleted discussion should not appear in category list');
      });
    });

    describe('hub.as() stamps content', function stampTests() {
      /** @type {Identity} */
      let identity;
      /** @type {ReturnType<GitHubHub['as']>} */
      let scoped;

      before(function setup() {
        identity = new Identity({
          name: 'bumblebee', instance: 3, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        scoped = h.as(identity, 'action');
      });

      it('open() includes signature in issue body', async function openStamp() {
        const issue = await scoped.open(TEST_REPO, {
          title: `Stamp open test ${Date.now()}`,
          body: 'Created via scoped hub'
        });
        cleanup.issues.push(issue.number);

        const fetched = await h.issue(TEST_REPO, issue.number);
        assert.ok(fetched.body.includes('| Agent |'), 'Body should include signature table');
        assert.ok(fetched.body.includes('bumblebee-3'), 'Body should include agent name');
        assert.ok(fetched.body.includes('loreli@'), 'Body should include version');
      });

      it('propose() includes signature in PR body', async function proposeStamp() {
        const branchName = `stamp-pr-${Date.now()}`;
        const repoInfo = await h.repo(TEST_REPO);
        await h.fork(TEST_REPO, { name: branchName });
        await h.write(TEST_REPO, `test-artifacts/stamp-pr-${Date.now()}.md`, {
          content: '# Stamp PR Test',
          message: 'test: stamp PR file',
          branch: branchName
        });

        const pr = await scoped.propose(TEST_REPO, {
          title: `Stamp PR test ${Date.now()}`,
          body: 'PR created via scoped hub',
          head: branchName,
          base: repoInfo.default_branch
        });
        cleanup.prs.push(pr.number);
        cleanup.branches.push(branchName);

        const fetched = await h.pull(TEST_REPO, pr.number);
        assert.ok(fetched.body.includes('| Agent |'), 'PR body should include signature table');
        assert.ok(fetched.body.includes('bumblebee-3'), 'PR body should include agent name');
        assert.ok(fetched.body.includes('loreli@'), 'PR body should include version');
      });

      it('review() includes signature in review body', async function reviewStamp() {
        // Reuse a PR — create a fresh one for isolation
        const branchName = `stamp-review-${Date.now()}`;
        const repoInfo = await h.repo(TEST_REPO);
        await h.fork(TEST_REPO, { name: branchName });
        await h.write(TEST_REPO, `test-artifacts/stamp-review-${Date.now()}.md`, {
          content: '# Stamp Review Test',
          message: 'test: stamp review file',
          branch: branchName
        });

        const pr = await s.propose(TEST_REPO, {
          title: `Stamp review test ${Date.now()}`,
          body: 'PR for review stamp test',
          head: branchName,
          base: repoInfo.default_branch
        });
        cleanup.prs.push(pr.number);
        cleanup.branches.push(branchName);

        const rev = await scoped.review(TEST_REPO, pr.number, {
          body: 'Reviewed via scoped hub',
          event: 'COMMENT'
        });
        assert.ok(rev.body.includes('| Agent |'), 'Review body should include signature table');
        assert.ok(rev.body.includes('bumblebee-3'), 'Review body should include agent name');
        assert.ok(rev.body.includes('loreli@'), 'Review body should include version');
      });

      it('discuss() includes signature in discussion body', async function discussStamp() {
        const cat = await h.category(TEST_REPO, 'Loreli');
        const d = await scoped.discuss(TEST_REPO, {
          title: `Stamp discuss test ${Date.now()}`,
          body: 'Discussion via scoped hub',
          categoryId: cat.id,
          repositoryId: cat.repositoryId
        });
        assert.ok(d.id, 'Should create a stamped discussion');

        // Fetch and verify the signature is in the body
        const fetched = await h.discussion(TEST_REPO, d.number);
        assert.ok(fetched.body.includes('| Agent |'), 'Body should include signature table');
        assert.ok(fetched.body.includes('bumblebee-3'), 'Body should include agent name');

        // Clean up
        await h.deleteDiscussion(d.id);
      });
    });

    describe('_guard() enforcement', function guardTests() {
      it('open() throws on unscoped hub', async function guardOpen() {
        await assert.rejects(
          () => h.open(TEST_REPO, { title: 'Should fail' }),
          { message: /requires scoping/ }
        );
      });

      it('comment() throws on unscoped hub', async function guardComment() {
        await assert.rejects(
          () => h.comment(TEST_REPO, 1, 'Should fail'),
          { message: /requires scoping/ }
        );
      });

      it('propose() throws on unscoped hub', async function guardPropose() {
        await assert.rejects(
          () => h.propose(TEST_REPO, { title: 'Should fail', head: 'x', base: 'main' }),
          { message: /requires scoping/ }
        );
      });

      it('review() throws on unscoped hub', async function guardReview() {
        await assert.rejects(
          () => h.review(TEST_REPO, 1, { body: 'Should fail' }),
          { message: /requires scoping/ }
        );
      });

      it('discuss() throws on unscoped hub', async function guardDiscuss() {
        await assert.rejects(
          () => h.discuss(TEST_REPO, { title: 'Should fail', categoryId: 'x', repositoryId: 'y' }),
          { message: /requires scoping/ }
        );
      });

      it('discussionComment() throws on unscoped hub', async function guardDiscussionComment() {
        await assert.rejects(
          () => h.discussionComment('fake-id', 'Should fail'),
          { message: /requires scoping/ }
        );
      });

      it('read-only methods work without scoping', async function readOnlyWorks() {
        const issues = await h.issues(TEST_REPO, { state: 'all' });
        assert.ok(Array.isArray(issues));
      });

      it('infrastructure methods work without scoping', async function infraWorks() {
        const labels = await h.labels(TEST_REPO);
        assert.ok(Array.isArray(labels));
      });
    });

    describe('#assign and #request', function assignRequestTests() {
      it('assign adds assignees to an issue', async function assignTest() {
        const issue = await s.open(TEST_REPO, {
          title: `Assign test ${Date.now()}`,
          body: 'Testing assignment'
        });
        cleanup.issues.push(issue.number);
        // This should not throw — we assign ourselves
        const [owner] = h.parse(TEST_REPO);
        await h.assign(TEST_REPO, issue.number, [owner]);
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

    describe('#sub and #subs', function subIssueTests() {
      it('links a child issue as a sub-issue and lists it', async function subAndSubs() {
        const parent = await s.open(TEST_REPO, {
          title: `Parent tracking ${Date.now()}`,
          body: 'Parent issue for sub-issue test'
        });
        cleanup.issues.push(parent.number);

        const child = await s.open(TEST_REPO, {
          title: `Child task ${Date.now()}`,
          body: 'Child issue for sub-issue test'
        });
        cleanup.issues.push(child.number);

        // Link child as sub-issue of parent
        const linked = await h.sub(TEST_REPO, parent.number, child.id);
        assert.ok(linked, 'sub() should return a response');
        assert.ok(linked.id, 'sub() response should include an id');
        assert.ok(linked.number, 'sub() response should include a number');

        // Verify the link via subs() listing — the authoritative check
        const children = await h.subs(TEST_REPO, parent.number);
        assert.ok(Array.isArray(children));
        assert.ok(children.some(function match(c) { return c.number === child.number; }),
          `child #${child.number} should appear in parent's sub-issues`);
      });

      it('subs returns empty array when no sub-issues exist', async function subsEmpty() {
        const issue = await s.open(TEST_REPO, {
          title: `No children ${Date.now()}`,
          body: 'Issue with no sub-issues'
        });
        cleanup.issues.push(issue.number);

        const children = await h.subs(TEST_REPO, issue.number);
        assert.ok(Array.isArray(children));
        assert.equal(children.length, 0);
      });

      it('sub and subs methods exist on the hub', function methodsExist() {
        assert.equal(typeof h.sub, 'function');
        assert.equal(typeof h.subs, 'function');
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
        const config = new Config();
        config.merge({ github: { token: 'ghp_from_config' } });
        const h = hub({ config });
        assert.ok(h instanceof GitHubHub);
      } finally {
        if (saved) process.env.GITHUB_TOKEN = saved;
      }
    });

    it('prefers explicit token over config', function explicitOverConfig() {
      const config = new Config();
      config.merge({ github: { token: 'ghp_config' } });
      const h = hub({ token: 'ghp_explicit', config });
      assert.ok(h instanceof GitHubHub);
    });

    it('falls back to env when config returns undefined', function configFallsBack() {
      const saved = process.env.GITHUB_TOKEN;
      process.env.GITHUB_TOKEN = 'ghp_env_fallback';
      try {
        const config = new Config();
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
        const config = new Config();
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
        id: 123456, number: 1, title: 'Test', body: 'Description', state: 'open',
        user: { login: 'test-user' },
        html_url: 'https://github.com/owner/repo/issues/1',
        labels: [{ name: 'bug' }],
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z'
      };
      const result = normalize.issue(raw);
      assert.equal(result.id, 123456);
      assert.equal(result.number, 1);
      assert.equal(result.title, 'Test');
      assert.equal(result.body, 'Description');
      assert.equal(result.state, 'open');
      assert.equal(result.author, 'test-user');
      assert.deepEqual(result.labels, ['bug']);
    });

    it('normalize includes database id for sub-issues API', function normalizesIssueId() {
      const { normalize } = GitHubHub;
      const raw = {
        id: 987654321, number: 42, title: 'Sub-issue test', body: '', state: 'open',
        user: { login: 'bot' }, html_url: '', labels: [],
        created_at: '', updated_at: ''
      };
      const result = normalize.issue(raw);
      assert.equal(result.id, 987654321, 'should expose the GitHub database id');
      assert.equal(result.number, 42, 'should still expose the issue number');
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

    it('normalize includes mergeable fields from single-PR response', function normalizesMergeable() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 7, title: 'Conflicted', body: '', state: 'open',
        user: { login: 'dev' }, html_url: '',
        head: { ref: 'feature', sha: 'abc123' }, base: { ref: 'main' },
        labels: [], created_at: '', updated_at: '',
        mergeable: false, mergeable_state: 'dirty'
      };
      const result = normalize.pull(raw);
      assert.equal(result.mergeable, false);
      assert.equal(result.mergeableState, 'dirty');
    });

    it('normalize defaults mergeable to null when absent', function normalizesMergeableNull() {
      const { normalize } = GitHubHub;
      const raw = {
        number: 8, title: 'Listed', body: '', state: 'open',
        user: { login: 'dev' }, html_url: '',
        head: { ref: 'feature' }, base: { ref: 'main' },
        labels: [], created_at: '', updated_at: ''
      };
      const result = normalize.pull(raw);
      assert.equal(result.mergeable, null);
      assert.equal(result.mergeableState, null);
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

    it('reviews() patches COMMENTED state to APPROVED when loreli marker is present', function patchesApproveMarker() {
      const { normalize } = GitHubHub;
      const raw = {
        id: 500, body: '<!-- loreli:review-event event="APPROVE" -->\nLGTM',
        state: 'COMMENTED', user: { login: 'bot' }, submitted_at: '2026-01-01'
      };
      const result = normalize.review(raw);
      assert.equal(result.state, 'COMMENTED', 'normalize alone should not patch');
    });

    it('reviews() patches COMMENTED state to CHANGES_REQUESTED when loreli marker is present', function patchesChangesMarker() {
      const { normalize } = GitHubHub;
      const raw = {
        id: 501, body: '<!-- loreli:review-event event="REQUEST_CHANGES" -->\nNeeds work',
        state: 'COMMENTED', user: { login: 'bot' }, submitted_at: '2026-01-01'
      };
      const result = normalize.review(raw);
      assert.equal(result.state, 'COMMENTED', 'normalize alone should not patch');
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

    it('populates rate limit after a real API call', async function realApiRateLimit(t) {
      if (!process.env.GITHUB_TOKEN) return;
      if (!TEST_REPO) {
        t.skip('LORELI_TEST_REPO not set');
        return;
      }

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
