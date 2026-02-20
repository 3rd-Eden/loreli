#!/usr/bin/env node

/**
 * Pretest cleanup script — ensures the GitHub test repository starts
 * from a clean slate before every test run.
 *
 * Closes stale issues, PRs, and branches left behind by previous test
 * runs, and removes discussions from the Loreli category. Skips silently when
 * GITHUB_TOKEN is not set (unit-only runs don't need GitHub).
 *
 * Runs as `pretest` in package.json:
 * ```json
 * { "pretest": "node scripts/clean-test-repo.js" }
 * ```
 */

import { GitHubHub } from 'loreli/hub';

const token = process.env.GITHUB_TOKEN;
const repo = process.env.LORELI_TEST_REPO;

if (!token) {
  console.log('[clean] GITHUB_TOKEN not set — skipping repo cleanup');
  process.exit(0);
}

if (!repo) {
  console.log('[clean] LORELI_TEST_REPO not set — skipping repo cleanup');
  process.exit(0);
}

const hub = new GitHubHub({ token });
const [owner, name] = repo.split('/');

/** @type {{ issues: number, prs: number, branches: number, discussions: number, labels: number }} */
const stats = { issues: 0, prs: 0, branches: 0, discussions: 0, labels: 0 };

/**
 * Close all open issues in the test repo.
 * The test repo exists solely for testing — every open issue is a
 * leftover from a previous run.
 *
 * Uses raw client with per_page: 100 and paginate() to ensure we
 * catch everything. The hub.issues() method defaults to 30 results,
 * which silently leaves leftovers behind.
 */
async function closeIssues() {
  const issues = await hub.client.paginate(hub.client.issues.listForRepo, {
    owner, repo: name,
    state: 'open',
    per_page: 100
  });

  for (const issue of issues) {
    // Skip PRs — the GitHub issues endpoint includes them
    if (issue.pull_request) continue;

    try {
      // Strip loreli labels so stale closed issues don't confuse
      // the reap guard in subsequent E2E runs
      const lorelied = issue.labels?.filter(function isLoreli(l) {
        const n = typeof l === 'string' ? l : l.name;
        return n?.startsWith('loreli');
      });

      if (lorelied?.length) {
        for (const label of lorelied) {
          const n = typeof label === 'string' ? label : label.name;
          try {
            await hub.client.issues.removeLabel({
              owner, repo: name,
              issue_number: issue.number,
              name: n
            });
          } catch { /* label may already be removed */ }
        }
      }

      await hub.client.issues.createComment({
        owner, repo: name,
        issue_number: issue.number,
        body: `**Closed by cleanup script** — \`scripts/clean-test-repo.js\` closed this issue as part of pre-test cleanup. No PR was merged for this issue.`
      });

      await hub.client.issues.update({
        owner, repo: name,
        issue_number: issue.number,
        state: 'closed'
      });
      stats.issues++;
    } catch { /* best-effort */ }
  }

  // Also strip loreli labels from already-closed issues left by previous runs
  const closed = await hub.client.paginate(hub.client.issues.listForRepo, {
    owner, repo: name,
    state: 'closed',
    labels: 'loreli',
    per_page: 100
  });

  for (const issue of closed) {
    if (issue.pull_request) continue;
    try {
      await hub.client.issues.removeLabel({
        owner, repo: name,
        issue_number: issue.number,
        name: 'loreli'
      });
    } catch { /* best-effort */ }
  }
}

/**
 * Close all open pull requests in the test repo.
 */
async function closePRs() {
  const prs = await hub.client.paginate(hub.client.pulls.list, {
    owner, repo: name,
    state: 'open',
    per_page: 100
  });

  for (const pr of prs) {
    try {
      await hub.client.issues.createComment({
        owner, repo: name,
        issue_number: pr.number,
        body: `**Closed by cleanup script** — \`scripts/clean-test-repo.js\` closed this PR as part of pre-test cleanup.`
      });

      await hub.client.pulls.update({
        owner, repo: name,
        pull_number: pr.number,
        state: 'closed'
      });
      stats.prs++;
    } catch { /* best-effort */ }
  }
}

/**
 * Delete all non-default branches. Since this is a dedicated test
 * repo, every non-default branch is a leftover.
 */
async function deleteBranches() {
  const info = await hub.repo(repo);
  const defaultBranch = info.default_branch;

  const branches = await hub.client.paginate(hub.client.repos.listBranches, {
    owner, repo: name,
    per_page: 100
  });

  for (const branch of branches) {
    if (branch.name === defaultBranch) continue;

    try {
      await hub.client.git.deleteRef({
        owner, repo: name,
        ref: `heads/${branch.name}`
      });
      stats.branches++;
    } catch { /* best-effort — branch may be protected */ }
  }
}

/**
 * Delete all discussions in the Loreli category.
 *
 * Discussions are the planning primitive — all plan proposals live here.
 * On cleanup we find the Loreli category, list all discussions, and
 * delete each one via the deleteDiscussion GraphQL mutation.
 */
async function cleanDiscussions() {
  let categoryId;

  try {
    const cat = await hub.category(repo, 'Loreli');
    categoryId = cat.id;
  } catch {
    // No Loreli category — nothing to clean
    return;
  }

  const discussions = await hub.discussions(repo, categoryId);

  for (const disc of discussions) {
    try {
      await hub.deleteDiscussion(disc.id);
      stats.discussions++;
    } catch { /* best-effort */ }
  }
}

/**
 * Delete labels left behind by integration tests.
 *
 * Test runs create ephemeral `label-apply-<timestamp>` and
 * `test-label-<timestamp>` labels. These accumulate across runs
 * and clutter the label list.
 */
async function cleanLabels() {
  const labels = await hub.client.paginate(hub.client.issues.listLabelsForRepo, {
    owner, repo: name,
    per_page: 100
  });

  const stale = labels.filter(function isTestLabel(l) {
    return l.name.startsWith('label-apply-') || l.name.startsWith('test-label-');
  });

  for (const label of stale) {
    try {
      await hub.client.issues.deleteLabel({
        owner, repo: name,
        name: label.name
      });
      stats.labels++;
    } catch { /* best-effort */ }
  }
}

/**
 * Kill the loreli tmux session and any zombie E2E processes.
 *
 * Previous E2E runs leave behind Node.js processes with active
 * setInterval reactors. Without killing them, multiple reactors
 * dispatch work against the same GitHub repo simultaneously —
 * the root cause of runaway review dispatch.
 */
async function killZombies() {
  const { execSync } = await import('node:child_process');

  // Kill the loreli tmux session (agent panes)
  try {
    execSync('tmux kill-session -t loreli 2>/dev/null');
    console.log('[clean] killed loreli tmux session');
  } catch { /* no session to kill */ }

  // Kill zombie E2E test processes from previous runs.
  // Uses the test file name as a reliable identifier.
  try {
    const result = execSync("ps aux | grep 'workflow.test' | grep -v grep | awk '{print $2}'", { encoding: 'utf8' });
    const pids = result.trim().split('\n').filter(Boolean);

    // Exclude our own PID to avoid self-kill
    const self = process.pid;
    const zombies = pids.filter(function notSelf(p) { return Number(p) !== self; });

    if (zombies.length) {
      execSync(`kill -9 ${zombies.join(' ')} 2>/dev/null`);
      console.log(`[clean] killed ${zombies.length} zombie E2E processes`);
    }
  } catch { /* no zombies to kill */ }

  // Kill any orphaned loreli MCP server processes
  try {
    const result = execSync("ps aux | grep 'loreli.*mcp' | grep -v grep | awk '{print $2}'", { encoding: 'utf8' });
    const pids = result.trim().split('\n').filter(Boolean);

    if (pids.length) {
      execSync(`kill -9 ${pids.join(' ')} 2>/dev/null`);
      console.log(`[clean] killed ${pids.length} orphaned loreli MCP processes`);
    }
  } catch { /* nothing to kill */ }
}

/**
 * Remove code-golf artifacts from main that were merged by previous
 * E2E runs. Without this, the next agent's PR branch conflicts with
 * stale content on main, causing 405 "not mergeable" during land().
 */
async function cleanCodeGolf() {
  const info = await hub.repo(repo);
  const defaultBranch = info.default_branch;

  try {
    const { data: contents } = await hub.client.repos.getContent({
      owner, repo: name,
      path: 'code-golf',
      ref: defaultBranch
    });

    if (!Array.isArray(contents)) return;

    // Delete each file in code-golf/ via the Contents API
    for (const file of contents) {
      try {
        await hub.client.repos.deleteFile({
          owner, repo: name,
          path: file.path,
          message: `clean: remove ${file.path} from previous E2E run`,
          sha: file.sha,
          branch: defaultBranch
        });
      } catch { /* best-effort */ }
    }

    // Delete the directory itself by removing its last file (directory auto-deletes)
    console.log(`[clean] removed ${contents.length} code-golf artifacts from ${defaultBranch}`);
  } catch {
    // code-golf/ doesn't exist — nothing to clean
  }
}

/**
 * Run all cleanup tasks. Order matters: PRs before branches
 * since open PRs hold branch references.
 */
async function clean() {
  const start = Date.now();
  console.log(`[clean] cleaning test repo: ${repo}`);

  // Kill zombie processes FIRST — they interfere with GitHub cleanup
  await killZombies();

  // PRs first — they block branch deletion
  await closePRs();
  await closeIssues();
  await deleteBranches();
  await cleanDiscussions();
  await cleanLabels();
  await cleanCodeGolf();

  const elapsed = Date.now() - start;
  const total = stats.issues + stats.prs + stats.branches + stats.discussions + stats.labels;

  if (total === 0) {
    console.log(`[clean] repo already clean (${elapsed}ms)`);
  } else {
    console.log(
      `[clean] done in ${elapsed}ms — ` +
      `closed ${stats.issues} issues, ${stats.prs} PRs, ` +
      `deleted ${stats.branches} branches, ${stats.discussions} discussions, ${stats.labels} labels`
    );
  }
}

clean().catch(function fatal(err) {
  console.error(`[clean] failed: ${err.message}`);
  // Don't fail the test run — cleanup is best-effort
  process.exit(0);
});
