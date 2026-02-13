import { Octokit } from '@octokit/rest';
import { BaseHub } from './base.js';
import { logger } from '../../log/src/index.js';

const log = logger('hub');

/**
 * Default threshold (fraction) below which a rate limit warning is emitted.
 * @type {number}
 */
const RATE_WARN_THRESHOLD = 0.2;

/**
 * Maximum retry attempts for rate-limited (429) responses.
 * @type {number}
 */
const MAX_RETRIES = 3;

/**
 * Calculate exponential backoff with jitter.
 *
 * @param {number} attempt - Zero-based retry attempt number.
 * @returns {number} Milliseconds to wait.
 */
function backoff(attempt) {
  const base = Math.pow(2, attempt) * 1000;
  const jitter = Math.random() * 500;
  return base + jitter;
}

/**
 * Parse the retry-after header from a 429 response.
 * GitHub may send `retry-after` as seconds to wait.
 *
 * @param {object} [headers] - Response headers.
 * @returns {number|null} Milliseconds to wait, or null if no header found.
 */
function parseRetryAfter(headers) {
  const value = headers?.['retry-after'];
  if (value == null) return null;
  const seconds = parseInt(value, 10);
  return Number.isNaN(seconds) ? null : seconds * 1000;
}

/**
 * Normalization functions that convert GitHub API responses into
 * provider-agnostic shapes. Exported as a static property on GitHubHub
 * so tests can verify the normalization logic without making API calls.
 */
const normalize = {
  /**
   * Normalize a GitHub issue object.
   *
   * @param {object} raw - Raw GitHub issue API response.
   * @returns {{number: number, title: string, body: string, state: string, author: string, url: string, labels: string[], created: string, updated: string}}
   */
  issue(raw) {
    return {
      number: raw.number,
      title: raw.title,
      body: raw.body ?? '',
      state: raw.state,
      author: raw.user?.login ?? '',
      url: raw.html_url,
      labels: (raw.labels ?? []).map(function extractName(l) {
        return typeof l === 'string' ? l : l.name;
      }),
      created: raw.created_at,
      updated: raw.updated_at
    };
  },

  /**
   * Normalize a GitHub pull request object.
   *
   * @param {object} raw - Raw GitHub PR API response.
   * @returns {{number: number, title: string, body: string, state: string, head: string, base: string, author: string, url: string, labels: string[], merged: boolean, created: string, updated: string}}
   */
  pull(raw) {
    return {
      number: raw.number,
      title: raw.title,
      body: raw.body ?? '',
      state: raw.state,
      head: raw.head?.ref ?? '',
      base: raw.base?.ref ?? '',
      author: raw.user?.login ?? '',
      url: raw.html_url,
      labels: (raw.labels ?? []).map(function extractName(l) {
        return typeof l === 'string' ? l : l.name;
      }),
      merged: raw.merged ?? false,
      created: raw.created_at,
      updated: raw.updated_at
    };
  },

  /**
   * Normalize a GitHub comment object.
   *
   * @param {object} raw - Raw GitHub comment API response.
   * @returns {{id: number, body: string, author: string, created: string}}
   */
  comment(raw) {
    return {
      id: raw.id,
      body: raw.body ?? '',
      author: raw.user?.login ?? '',
      created: raw.created_at
    };
  },

  /**
   * Normalize a GitHub review object.
   *
   * @param {object} raw - Raw GitHub review API response.
   * @returns {{id: number, body: string, state: string, author: string, submitted: string}}
   */
  review(raw) {
    return {
      id: raw.id,
      body: raw.body ?? '',
      state: raw.state,
      author: raw.user?.login ?? '',
      submitted: raw.submitted_at
    };
  }
};

/**
 * GitHub implementation of the BaseHub interface.
 * Uses @octokit/rest for all API interactions.
 *
 * @example
 * ```js
 * const h = new GitHubHub({ token: process.env.GITHUB_TOKEN });
 * const issues = await h.issues('owner/repo', { state: 'open' });
 * ```
 */
export class GitHubHub extends BaseHub {
  /**
   * Normalization functions for converting raw GitHub responses.
   * Exposed as a static property so tests can verify shapes.
   */
  static normalize = normalize;

  /**
   * @param {object} opts
   * @param {string} opts.token - GitHub personal access token.
   */
  constructor({ token }) {
    super();

    /**
     * Current rate limit state, updated after every REST API call.
     * GraphQL calls update via separate x-ratelimit headers.
     *
     * @type {{remaining: number|null, limit: number|null, reset: number|null, used: number|null}}
     */
    this.rateLimit = { remaining: null, limit: null, reset: null, used: null };

    this.client = new Octokit({ auth: token });

    const self = this;

    /**
     * Wrap every request to extract rate limit headers and retry on 429.
     * Uses Octokit's hook.wrap API (before-after-hook).
     */
    this.client.hook.wrap('request', async function rateLimitHook(request, options) {
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        let response;
        try {
          response = await request(options);
        } catch (err) {
          // Octokit throws on non-2xx; check for 429 (secondary rate limit)
          if (err.status === 429 && attempt < MAX_RETRIES) {
            const wait = parseRetryAfter(err.response?.headers) ?? backoff(attempt);
            await new Promise(function delay(r) { setTimeout(r, wait); });
            continue;
          }
          // Still extract rate limit info from error responses
          if (err.response?.headers) {
            self._updateRateLimit(err.response.headers);
          }
          throw err;
        }

        // Successful response — extract rate limit headers
        if (response.headers) {
          self._updateRateLimit(response.headers);
        }

        return response;
      }
    });
  }

  /**
   * Parse rate limit headers from a GitHub API response and update internal state.
   * Emits a warning when remaining requests drop below the configured threshold.
   *
   * @param {object} headers - Response headers object.
   */
  _updateRateLimit(headers) {
    const remaining = parseInt(headers['x-ratelimit-remaining'], 10);
    const limit = parseInt(headers['x-ratelimit-limit'], 10);
    const reset = parseInt(headers['x-ratelimit-reset'], 10);
    const used = parseInt(headers['x-ratelimit-used'], 10);

    if (!Number.isNaN(remaining)) this.rateLimit.remaining = remaining;
    if (!Number.isNaN(limit)) this.rateLimit.limit = limit;
    if (!Number.isNaN(reset)) this.rateLimit.reset = reset;
    if (!Number.isNaN(used)) this.rateLimit.used = used;

    // Warn when below threshold — use callback if set, else log directly
    if (this.rateLimit.remaining !== null && this.rateLimit.limit !== null && this.rateLimit.limit > 0) {
      const ratio = this.rateLimit.remaining / this.rateLimit.limit;
      if (ratio < RATE_WARN_THRESHOLD) {
        const resetDate = this.rateLimit.reset ? new Date(this.rateLimit.reset * 1000).toISOString() : 'unknown';
        if (this._onRateLimitWarning) {
          this._onRateLimitWarning({
            remaining: this.rateLimit.remaining,
            limit: this.rateLimit.limit,
            reset: resetDate,
            ratio
          });
        } else {
          log.warn(`rate limit low: ${this.rateLimit.remaining}/${this.rateLimit.limit} (${Math.round(ratio * 100)}%), resets ${resetDate}`);
        }
        // Early return to avoid the duplicate call below
        return;
      }
    }
  }

  /**
   * Get current rate limit information.
   * Returns the last-observed rate limit state from GitHub API response headers.
   *
   * @returns {{remaining: number|null, limit: number|null, reset: string|null, used: number|null, ratio: number|null}}
   */
  rates() {
    const { remaining, limit, reset, used } = this.rateLimit;
    return {
      remaining,
      limit,
      used,
      reset: reset ? new Date(reset * 1000).toISOString() : null,
      ratio: (remaining !== null && limit !== null && limit > 0)
        ? Math.round((remaining / limit) * 100) / 100
        : null
    };
  }

  /**
   * Register a callback invoked when rate limit drops below 20%.
   * The callback receives `{ remaining, limit, reset, ratio }`.
   *
   * @param {function} fn - Warning handler.
   */
  set onRateLimitWarning(fn) {
    this._onRateLimitWarning = fn;
  }

  /**
   * Parse an "owner/repo" string into [owner, repo].
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {[string, string]} Tuple of [owner, repo].
   */
  parse(repo) {
    const [owner, name] = repo.split('/');
    return [owner, name];
  }

  // --- Issues ---

  async issues(repo, opts = {}) {
    log.debug(`issues: ${repo} state=${opts.state ?? 'open'}`);
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.listForRepo({
      owner, repo: name,
      state: opts.state ?? 'open',
      labels: opts.labels?.join(',')
    });
    return data.filter(function notPR(i) { return !i.pull_request; }).map(normalize.issue);
  }

  async issue(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.get({ owner, repo: name, issue_number: number });
    return normalize.issue(data);
  }

  async open(repo, opts) {
    log.debug(`open issue: ${repo} title="${opts.title}"`);
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.create({
      owner, repo: name,
      title: opts.title,
      body: opts.body,
      labels: opts.labels
    });
    return normalize.issue(data);
  }

  async comment(repo, number, body) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.createComment({
      owner, repo: name, issue_number: number, body
    });
    return normalize.comment(data);
  }

  async comments(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.listComments({
      owner, repo: name, issue_number: number
    });
    return data.map(normalize.comment);
  }

  // --- Pull Requests ---

  async pulls(repo, opts = {}) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.list({
      owner, repo: name,
      state: opts.state ?? 'open'
    });
    return data.map(normalize.pull);
  }

  async pull(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.get({ owner, repo: name, pull_number: number });
    return normalize.pull(data);
  }

  async propose(repo, opts) {
    log.debug(`propose PR: ${repo} head=${opts.head} base=${opts.base ?? 'main'}`);
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.create({
      owner, repo: name,
      title: opts.title,
      body: opts.body,
      head: opts.head,
      base: opts.base ?? 'main'
    });

    // Apply labels to the PR (PRs are issues in GitHub)
    if (opts.labels?.length) {
      await this.label(repo, data.number, opts.labels);
    }

    return normalize.pull(data);
  }

  async merge(repo, number, opts = {}) {
    const [owner, name] = this.parse(repo);
    await this.client.pulls.merge({
      owner, repo: name, pull_number: number,
      merge_method: opts.method ?? 'squash'
    });
  }

  async files(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.listFiles({
      owner, repo: name, pull_number: number
    });
    return data.map(function normalizeFile(f) {
      return { filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions };
    });
  }

  // --- Reviews ---

  async review(repo, number, opts) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.createReview({
      owner, repo: name, pull_number: number,
      body: opts.body,
      event: opts.event ?? 'COMMENT',
      comments: opts.comments
    });
    return normalize.review(data);
  }

  async reviews(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.listReviews({
      owner, repo: name, pull_number: number
    });
    return data.map(normalize.review);
  }

  async annotate(repo, number, opts) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.createReviewComment({
      owner, repo: name, pull_number: number,
      body: opts.body,
      path: opts.path,
      line: opts.line,
      commit_id: opts.commit
    });
    return normalize.comment(data);
  }

  // --- Contents ---

  async read(repo, path, opts = {}) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.repos.getContent({
      owner, repo: name, path, ref: opts.ref
    });

    if (Array.isArray(data)) {
      return data.map(function normalizeEntry(e) {
        return { name: e.name, path: e.path, type: e.type, sha: e.sha };
      });
    }

    // Single file: decode content from base64
    const content = data.content ? Buffer.from(data.content, 'base64').toString('utf8') : '';
    return { name: data.name, path: data.path, type: data.type, sha: data.sha, content };
  }

  async write(repo, path, opts) {
    const [owner, name] = this.parse(repo);
    const encoded = Buffer.from(opts.content).toString('base64');

    // Check if file exists to get its SHA for updates
    let sha;
    try {
      const existing = await this.read(repo, path, { ref: opts.branch });
      sha = existing.sha;
    } catch { /* file doesn't exist yet */ }

    const { data } = await this.client.repos.createOrUpdateFileContents({
      owner, repo: name, path,
      message: opts.message ?? `Update ${path}`,
      content: encoded,
      branch: opts.branch,
      sha
    });
    return { path: data.content.path, sha: data.content.sha };
  }

  async tree(repo, opts = {}) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.repos.getContent({
      owner, repo: name, path: opts.path ?? ''
    });
    return (Array.isArray(data) ? data : [data]).map(function normalizeEntry(e) {
      return { name: e.name, path: e.path, type: e.type, sha: e.sha };
    });
  }

  // --- Repository ---

  async repo(repo) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.repos.get({ owner, repo: name });
    return {
      name: data.full_name,
      description: data.description ?? '',
      default_branch: data.default_branch,
      private: data.private,
      url: data.html_url
    };
  }

  async branch(repo, name) {
    const [owner, repoName] = this.parse(repo);
    const { data } = await this.client.repos.getBranch({ owner, repo: repoName, branch: name });
    return { name: data.name, sha: data.commit.sha, protected: data.protected };
  }

  async fork(repo, opts) {
    const [owner, name] = this.parse(repo);
    const sha = opts.from
      ? (await this.branch(repo, opts.from)).sha
      : (await this.branch(repo, (await this.repo(repo)).default_branch)).sha;

    await this.client.git.createRef({
      owner, repo: name,
      ref: `refs/heads/${opts.name}`,
      sha
    });
    return { name: opts.name, sha };
  }

  // --- Labels ---

  async label(repo, number, labels) {
    const [owner, name] = this.parse(repo);
    await this.client.issues.addLabels({
      owner, repo: name, issue_number: number, labels
    });
  }

  /**
   * List all labels in a repository.
   *
   * @param {string} repo - "owner/name" repository.
   * @returns {Promise<Array<{name: string, color: string, description: string}>>}
   */
  async labels(repo) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.listLabelsForRepo({
      owner, repo: name, per_page: 100
    });
    return data.map(function norm(l) {
      return { name: l.name, color: l.color, description: l.description ?? '' };
    });
  }

  /**
   * Ensure a set of labels exist in a repository, creating any that are missing.
   * Idempotent — safe to call repeatedly with the same labels.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {Array<{name: string, color: string, description?: string}>} required - Labels to ensure.
   * @returns {Promise<string[]>} Names of labels that were created.
   */
  async ensure(repo, required) {
    log.debug(`ensure labels: ${repo} (${required.length} required)`);
    const existing = await this.labels(repo);
    const names = new Set(existing.map(function name(l) { return l.name; }));
    const [owner, repoName] = this.parse(repo);
    const created = [];

    for (const entry of required) {
      if (!names.has(entry.name)) {
        await this.client.issues.createLabel({
          owner, repo: repoName,
          name: entry.name,
          color: (entry.color ?? 'ededed').replace('#', ''),
          description: entry.description ?? ''
        });
        created.push(entry.name);
      }
    }

    return created;
  }

  // --- Projects V2 (GraphQL) ---

  /**
   * Get or create a GitHub Projects V2 board for a repository.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {string} title - Project board title.
   * @returns {Promise<{id: string, title: string}>}
   */
  async board(repo, title) {
    const [owner] = this.parse(repo);

    // Query existing projects on the owner (user or org) — not the repo,
    // because createProjectV2 creates projects on the owner, not on the repo.
    // We try user first, fall back to org if not found.
    const query = `query($owner: String!) {
      user(login: $owner) {
        id
        projectsV2(first: 100) {
          nodes { id title }
        }
      }
    }`;

    let ownerId;
    let projects = [];

    try {
      const result = await this.client.graphql(query, { owner });
      ownerId = result.user.id;
      projects = result.user.projectsV2.nodes;
    } catch {
      // Fall back to organization
      const orgQuery = `query($owner: String!) {
        organization(login: $owner) {
          id
          projectsV2(first: 100) {
            nodes { id title }
          }
        }
      }`;
      const orgResult = await this.client.graphql(orgQuery, { owner });
      ownerId = orgResult.organization.id;
      projects = orgResult.organization.projectsV2.nodes;
    }

    const existing = projects.find(function match(p) { return p.title === title; });
    if (existing) return { id: existing.id, title: existing.title };

    // Create a new project on the owner
    const mutation = `mutation($ownerId: ID!, $title: String!) {
      createProjectV2(input: { ownerId: $ownerId, title: $title }) {
        projectV2 { id title }
      }
    }`;

    const created = await this.client.graphql(mutation, { ownerId, title });
    return {
      id: created.createProjectV2.projectV2.id,
      title: created.createProjectV2.projectV2.title
    };
  }

  /**
   * List draft issues on a GitHub Projects V2 board.
   *
   * @param {string} boardId - Project V2 node ID.
   * @returns {Promise<Array<{id: string, title: string, body: string}>>}
   */
  async drafts(boardId) {
    const query = `query($id: ID!) {
      node(id: $id) {
        ... on ProjectV2 {
          items(first: 100) {
            nodes {
              id
              content {
                ... on DraftIssue { title body }
                __typename
              }
            }
          }
        }
      }
    }`;

    const result = await this.client.graphql(query, { id: boardId });
    const items = result.node?.items?.nodes ?? [];

    return items
      .filter(function isDraft(item) { return item.content?.__typename === 'DraftIssue'; })
      .map(function normDraft(item) {
        return { id: item.id, title: item.content.title, body: item.content.body ?? '' };
      });
  }

  /**
   * Create a draft issue on a GitHub Projects V2 board.
   *
   * @param {string} boardId - Project V2 node ID.
   * @param {object} opts
   * @param {string} opts.title - Draft title.
   * @param {string} [opts.body] - Draft body.
   * @returns {Promise<{id: string}>}
   */
  async draft(boardId, opts) {
    const mutation = `mutation($projectId: ID!, $title: String!, $body: String) {
      addProjectV2DraftIssue(input: { projectId: $projectId, title: $title, body: $body }) {
        projectItem { id }
      }
    }`;

    const result = await this.client.graphql(mutation, {
      projectId: boardId,
      title: opts.title,
      body: opts.body ?? ''
    });

    return { id: result.addProjectV2DraftIssue.projectItem.id };
  }

  /**
   * Promote a draft issue to a real GitHub issue.
   * Creates the issue via REST, adds it to the project, and removes the draft.
   *
   * @param {string} boardId - Project V2 node ID.
   * @param {string} draftId - Draft item node ID.
   * @param {string} repo - "owner/name" repository where the issue will be created.
   * @returns {Promise<{number: number, title: string}>}
   */
  async promote(boardId, draftId, repo) {
    // Read the draft content
    const allDrafts = await this.drafts(boardId);
    const target = allDrafts.find(function match(d) { return d.id === draftId; });
    if (!target) throw new Error(`Draft "${draftId}" not found on board`);

    // Create a real issue
    const issue = await this.open(repo, { title: target.title, body: target.body });

    // Add the issue to the project board
    const [owner, name] = this.parse(repo);
    const repoQuery = `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        issue(number: $number) { id }
      }
    }`;
    const repoResult = await this.client.graphql(repoQuery, { owner, name, number: issue.number });
    const contentId = repoResult.repository.issue.id;

    const addMutation = `mutation($projectId: ID!, $contentId: ID!) {
      addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
        item { id }
      }
    }`;
    await this.client.graphql(addMutation, { projectId: boardId, contentId });

    // Remove the draft
    const deleteMutation = `mutation($projectId: ID!, $itemId: ID!) {
      deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
        deletedItemId
      }
    }`;
    await this.client.graphql(deleteMutation, { projectId: boardId, itemId: draftId });

    return { number: issue.number, title: issue.title };
  }

  /**
   * Archive an item on a GitHub Projects V2 board.
   *
   * @param {string} boardId - Project V2 node ID.
   * @param {string} itemId - Item node ID to archive.
   * @returns {Promise<{id: string}>}
   */
  async archive(boardId, itemId) {
    const mutation = `mutation($projectId: ID!, $itemId: ID!) {
      archiveProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
        item { id }
      }
    }`;

    const result = await this.client.graphql(mutation, { projectId: boardId, itemId });
    return { id: result.archiveProjectV2Item.item.id };
  }

  // --- Human Merge Gate ---

  /**
   * Assign users to an issue or PR.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue or PR number.
   * @param {string[]} usernames - GitHub usernames to assign.
   * @returns {Promise<void>}
   */
  async assign(repo, number, usernames) {
    const [owner, name] = this.parse(repo);
    await this.client.issues.addAssignees({
      owner, repo: name, issue_number: number, assignees: usernames
    });
  }

  /**
   * Request reviews from users on a PR.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - PR number.
   * @param {string[]} usernames - GitHub usernames to request review from.
   * @returns {Promise<void>}
   */
  async request(repo, number, usernames) {
    const [owner, name] = this.parse(repo);
    await this.client.pulls.requestReviewers({
      owner, repo: name, pull_number: number, reviewers: usernames
    });
  }

  /**
   * Return comments on a PR posted after a given timestamp.
   * The caller is responsible for filtering out agent comments.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - PR number.
   * @param {string} since - ISO timestamp; only comments after this are returned.
   * @returns {Promise<Array<{id: number, body: string, author: string, created: string}>>}
   */
  async pending(repo, number, since) {
    const all = await this.comments(repo, number);
    return all.filter(function afterGate(c) {
      return c.created > since;
    });
  }

  // --- Convenience Methods ---

  /**
   * Post a claim comment on an issue.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue number.
   * @param {object} identity - Agent identity with a `name` property.
   * @returns {Promise<object>} The created comment.
   */
  async claim(repo, number, identity) {
    return this.comment(repo, number, `Claimed by **${identity.name}**`);
  }

  /**
   * Determine who claimed an issue first by checking the first comment.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue number.
   * @returns {Promise<string|null>} Author of the first claim comment, or null.
   */
  async claimant(repo, number) {
    const allComments = await this.comments(repo, number);
    const claimComment = allComments.find(function isClaim(c) {
      return c.body.includes('Claimed by');
    });
    return claimComment?.author ?? null;
  }

  /**
   * Post a sign-off comment on a PR.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - PR number.
   * @param {object} identity - Agent identity with a `name` property.
   * @returns {Promise<object>} The created comment.
   */
  async signoff(repo, number, identity) {
    return this.comment(repo, number, `Approved by **${identity.name}**`);
  }

  /**
   * Discover existing GitHub workflow templates in a repository.
   *
   * @param {string} repo - "owner/name" repository.
   * @returns {Promise<object>} Map of template types to paths found.
   */
  async discover(repo) {
    const templates = { pr: null, issue: null, codeowners: null, contributing: null, config: null };
    const checks = [
      ['.github/pull_request_template.md', 'pr'],
      ['.github/PULL_REQUEST_TEMPLATE.md', 'pr'],
      ['.github/ISSUE_TEMPLATE', 'issue'],
      ['CODEOWNERS', 'codeowners'],
      ['CONTRIBUTING.md', 'contributing'],
      ['loreli.yml', 'config']
    ];

    for (const [path, key] of checks) {
      try {
        await this.read(repo, path);
        templates[key] = path;
      } catch { /* not found */ }
    }

    return templates;
  }

  /**
   * Commit scaffolding files to a repository's .github/ directory.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {Array<{path: string, content: string}>} files - Files to commit.
   * @returns {Promise<void>}
   */
  async scaffold(repo, files) {
    for (const file of files) {
      await this.write(repo, file.path, {
        content: file.content,
        message: `chore: scaffold ${file.path}`
      });
    }
  }
}
