/**
 * Context resolution engine — the read path.
 *
 * Traverses the decision chain from code to commits to PRs to issues
 * to discussions, assembling the full context of why code exists.
 * No LLM dependency — pure Git + GitHub API resolution.
 *
 * @module loreli/context
 */

import { parse } from 'loreli/marker';

/**
 * Regex to detect `Closes #N`, `Fixes #N`, or `Resolves #N` patterns
 * in PR/issue bodies (GitHub auto-linking keywords).
 *
 * @type {RegExp}
 */
const CLOSE_RE = /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;

/**
 * Resolve a file line to its originating commit and associated PRs.
 * Runs git blame locally, then correlates the commit SHA to PRs via
 * the GitHub API.
 *
 * @param {object} workspace - Workspace module with blame() function.
 * @param {object} hub - Hub instance for GitHub API calls.
 * @param {string} repo - "owner/name" repository.
 * @param {string} cwd - Local clone directory.
 * @param {string} file - Relative file path.
 * @param {number} line - 1-based line number.
 * @returns {Promise<{sha: string, author: string, date: string, summary: string, prs: Array<{number: number, title: string, state: string}>}>}
 */
export async function blame(workspace, hub, repo, cwd, file, line) {
  const info = await workspace.blame(cwd, file, line);
  let prs = [];
  try {
    prs = await hub.associatedPulls(repo, info.sha);
  } catch { /* commit may predate the repo or have no associated PRs */ }
  return { ...info, prs };
}

/**
 * Retrieve recent commit history for a file with associated PRs.
 *
 * @param {object} workspace - Workspace module with gitlog() function.
 * @param {object} hub - Hub instance for GitHub API calls.
 * @param {string} repo - "owner/name" repository.
 * @param {string} cwd - Local clone directory.
 * @param {string} file - Relative file path.
 * @param {object} [opts] - Options.
 * @param {number} [opts.limit=10] - Maximum commits to return.
 * @returns {Promise<Array<{sha: string, date: string, message: string, prs: Array<{number: number, title: string, state: string}>}>>}
 */
export async function history(workspace, hub, repo, cwd, file, opts = {}) {
  const commits = await workspace.gitlog(cwd, file, opts);
  const results = [];
  for (const commit of commits) {
    let prs = [];
    try {
      prs = await hub.associatedPulls(repo, commit.sha);
    } catch { /* non-fatal */ }
    results.push({ ...commit, prs });
  }
  return results;
}

/**
 * Walk the decision chain from a PR number to its linked issues
 * and discussions, collecting all comments and traces.
 *
 * @param {object} hub - Hub instance.
 * @param {string} repo - "owner/name" repository.
 * @param {number} pr - Pull request number.
 * @returns {Promise<{pr: object, issues: Array<object>, discussions: Array<object>}>}
 */
export async function resolve(hub, repo, pr) {
  const pull = await hub.pull(repo, pr);
  const prComments = await hub.comments(repo, pr);

  // Extract linked issue numbers from PR body
  const linked = new Set();
  let match;
  while ((match = CLOSE_RE.exec(pull.body)) !== null) {
    linked.add(parseInt(match[1], 10));
  }

  // Also check sub-issues
  try {
    const subs = await hub.subs(repo, pr);
    for (const sub of subs) linked.add(sub.number);
  } catch { /* sub-issues API may not be available */ }

  const issues = [];
  const discussions = [];
  const seen = new Set();

  for (const num of linked) {
    if (seen.has(num)) continue;
    seen.add(num);

    try {
      const issue = await hub.issue(repo, num);
      const comments = await hub.comments(repo, num);
      issues.push({ ...issue, comments });

      // Look for discussion references in issue body/comments
      const bodies = [issue.body, ...comments.map(function body(c) { return c.body; })];
      for (const body of bodies) {
        const discRef = body?.match(/#(\d+)/g);
        if (!discRef) continue;
        for (const ref of discRef) {
          const discNum = parseInt(ref.slice(1), 10);
          if (seen.has(discNum)) continue;
          seen.add(discNum);
          try {
            const disc = await hub.discussion(repo, discNum);
            const discComments = await hub.discussionComments(disc.id);
            discussions.push({ ...disc, comments: discComments });
          } catch { /* not a discussion number */ }
        }
      }
    } catch { /* issue may not exist */ }
  }

  return { pr: { ...pull, comments: prComments }, issues, discussions };
}

/**
 * Search across issues, PRs, and discussions using GitHub Search API.
 *
 * @param {object} hub - Hub instance.
 * @param {string} repo - "owner/name" repository.
 * @param {string} query - Search keywords.
 * @returns {Promise<Array<{number: number, title: string, type: string, url: string}>>}
 */
export async function search(hub, repo, query) {
  return hub.searchIssues(repo, query);
}

/**
 * Build a full context chain from resolved items, including trace
 * blocks. Unlike the `read` tool which strips traces via
 * `excise(body, 'trace')`, this function preserves them.
 *
 * @param {object} hub - Hub instance.
 * @param {string} repo - "owner/name" repository.
 * @param {Array<{type: string, number: number}>} items - Items to chain.
 * @returns {Promise<Array<{type: string, number: number, title: string, body: string, comments: Array<object>, trace: object|null}>>}
 */
export async function chain(hub, repo, items) {
  const results = [];

  for (const item of items) {
    try {
      if (item.type === 'pr') {
        const pull = await hub.pull(repo, item.number);
        const comments = await hub.comments(repo, item.number);
        const reviews = await hub.reviews(repo, item.number);
        const trace = parse(pull.body, 'trace');
        results.push({
          type: 'pr',
          number: pull.number,
          title: pull.title,
          body: pull.body,
          comments,
          reviews,
          trace
        });
      } else if (item.type === 'issue') {
        const issue = await hub.issue(repo, item.number);
        const comments = await hub.comments(repo, item.number);
        results.push({
          type: 'issue',
          number: issue.number,
          title: issue.title,
          body: issue.body,
          comments,
          trace: null
        });
      } else if (item.type === 'discussion') {
        const disc = await hub.discussion(repo, item.number);
        const comments = await hub.discussionComments(disc.id);
        const trace = parse(disc.body, 'trace');
        results.push({
          type: 'discussion',
          number: disc.number,
          title: disc.title,
          body: disc.body,
          comments,
          trace
        });
      }
    } catch { /* skip items that can't be resolved */ }
  }

  return results;
}
