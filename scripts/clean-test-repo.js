#!/usr/bin/env node

/**
 * Pretest cleanup script — ensures the GitHub test repository starts
 * from a clean slate before every test run.
 *
 * Closes stale issues, PRs, and branches left behind by previous test
 * runs, and removes project board items. Skips silently when
 * GITHUB_TOKEN is not set (unit-only runs don't need GitHub).
 *
 * Runs as `pretest` in package.json:
 * ```json
 * { "pretest": "node scripts/clean-test-repo.js" }
 * ```
 */

import { GitHubHub } from 'loreli/hub';

const token = process.env.GITHUB_TOKEN;
const repo = process.env.LORELI_TEST_REPO ?? 'akazemier-godaddy/loreli-agents';

if (!token) {
  console.log('[clean] GITHUB_TOKEN not set — skipping repo cleanup');
  process.exit(0);
}

const hub = new GitHubHub({ token });
const [owner, name] = repo.split('/');

/** @type {{ issues: number, prs: number, branches: number, boards: number }} */
const stats = { issues: 0, prs: 0, branches: 0, boards: 0 };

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
      await hub.client.issues.update({
        owner, repo: name,
        issue_number: issue.number,
        state: 'closed'
      });
      stats.issues++;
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
 * Delete all items from project boards associated with the test repo.
 */
async function cleanBoards() {
  try {
    const result = await hub.client.graphql(`query($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        projectsV2(first: 10) {
          nodes {
            id
            items(first: 100) {
              nodes { id }
            }
          }
        }
      }
    }`, { owner, repo: name });

    const projects = result.repository?.projectsV2?.nodes ?? [];

    for (const project of projects) {
      for (const item of project.items?.nodes ?? []) {
        try {
          await hub.client.graphql(`mutation($projectId: ID!, $itemId: ID!) {
            deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
              deletedItemId
            }
          }`, { projectId: project.id, itemId: item.id });
          stats.boards++;
        } catch { /* best-effort */ }
      }
    }
  } catch { /* project access may not be available */ }
}

/**
 * Run all cleanup tasks. Order matters: PRs before branches
 * since open PRs hold branch references.
 */
async function clean() {
  const start = Date.now();
  console.log(`[clean] cleaning test repo: ${repo}`);

  // PRs first — they block branch deletion
  await closePRs();
  await closeIssues();
  await deleteBranches();
  await cleanBoards();

  const elapsed = Date.now() - start;
  const total = stats.issues + stats.prs + stats.branches + stats.boards;

  if (total === 0) {
    console.log(`[clean] repo already clean (${elapsed}ms)`);
  } else {
    console.log(
      `[clean] done in ${elapsed}ms — ` +
      `closed ${stats.issues} issues, ${stats.prs} PRs, ` +
      `deleted ${stats.branches} branches, ${stats.boards} board items`
    );
  }
}

clean().catch(function fatal(err) {
  console.error(`[clean] failed: ${err.message}`);
  // Don't fail the test run — cleanup is best-effort
  process.exit(0);
});
