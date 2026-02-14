import { Octokit } from '@octokit/rest';
import { BaseHub } from './base.js';
import { logger } from 'loreli/log';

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
   * Wait for a mutation to settle in GitHub's eventually-consistent
   * indices. After a write (issue create, file write, PR create, etc.)
   * the corresponding list/get endpoint may not reflect the change
   * immediately. This method retries a verification function until it
   * returns truthy, using short exponential backoff.
   *
   * Applied automatically inside mutation methods so callers never
   * need to add manual delays.
   *
   * @param {function} verify - Async function that returns truthy when settled.
   * @param {string} label - Human-readable label for debug logging.
   * @param {object} [opts] - Options.
   * @param {number} [opts.retries=5] - Maximum retry attempts.
   * @param {number} [opts.base=300] - Base delay in ms (doubles each attempt).
   * @param {number} [opts.cap=5000] - Maximum delay per attempt in ms.
   * @returns {Promise<void>}
   */
  async _settle(verify, label, { retries = 5, base = 300, cap = 5000 } = {}) {
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        if (await verify()) return;
      } catch { /* verification may throw before the resource is visible */ }

      const wait = Math.min(base * Math.pow(2, attempt), cap);
      log.debug(`settle(${label}): attempt ${attempt + 1}/${retries}, waiting ${wait}ms`);
      await new Promise(function delay(r) { setTimeout(r, wait); });
    }

    // Final attempt — if this fails, log warning but don't throw.
    // The resource was created; the index is just slow.
    log.warn(`settle(${label}): gave up after ${retries} attempts — index may be stale`);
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

  /**
   * Return a scoped hub that auto-appends the agent's signature to
   * every content-producing GitHub call (comments, issues, PRs, drafts).
   * Uses prototype delegation so no state leaks to the parent instance.
   *
   * @param {object} identity - Agent Identity instance with signature().
   * @param {string} role - Agent role for the signature block.
   * @returns {GitHubHub} Scoped hub.
   */
  as(identity, role) {
    const scoped = Object.create(this);
    scoped._identity = identity;
    scoped._role = role;
    return scoped;
  }

  /**
   * Throw if a content-producing method is called on an unscoped hub.
   * Every automated interaction must carry an identity for traceability.
   *
   * @param {string} method - Method name for the error message.
   * @throws {Error} When the hub has not been scoped via as().
   */
  _guard(method) {
    if (!this._identity) {
      throw new Error(`hub.${method}() requires scoping — call hub.as(identity, role) first`);
    }
  }

  /**
   * Append the active agent signature to a body string.
   *
   * @param {string} body - Original content.
   * @returns {string} Body with signature appended.
   */
  _stamp(body) {
    const sig = this._identity?.signature?.(this._role) ?? '';
    return sig ? `${body}${sig}` : body;
  }

  /**
   * Merge identity labels with explicitly-passed labels.
   * When scoped, auto-includes the agent's identity labels (loreli,
   * provider, model, role). Deduplicates the merged set.
   *
   * @param {string[]} [explicit] - Caller-supplied labels.
   * @returns {string[]|undefined} Merged labels, or undefined when empty.
   */
  _labels(explicit) {
    const auto = this._identity?.labels?.(this._role) ?? [];
    if (!auto.length) return explicit ?? undefined;
    return [...new Set([...auto, ...(explicit ?? [])])];
  }

  // --- Issues ---

  /**
   * List issues for a repository, excluding pull requests.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {object} [opts] - Filter options.
   * @param {string} [opts.state='open'] - Issue state filter ('open', 'closed', 'all').
   * @param {string[]} [opts.labels] - Filter by label names.
   * @returns {Promise<Array<{number: number, title: string, body: string, state: string, author: string, url: string, labels: string[], created: string, updated: string}>>}
   */
  async issues(repo, opts = {}) {
    log.debug(`issues: ${repo} state=${opts.state ?? 'open'}`);
    const [owner, name] = this.parse(repo);
    const data = await this.client.paginate(this.client.issues.listForRepo, {
      owner, repo: name,
      state: opts.state ?? 'open',
      labels: opts.labels?.join(','),
      per_page: 100
    });
    return data.filter(function notPR(i) { return !i.pull_request; }).map(normalize.issue);
  }

  /**
   * Get a single issue by number.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue number.
   * @returns {Promise<{number: number, title: string, body: string, state: string, author: string, url: string, labels: string[], created: string, updated: string}>}
   */
  async issue(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.get({ owner, repo: name, issue_number: number });
    return normalize.issue(data);
  }

  /**
   * Create a new issue. Requires scoping via as(identity, role).
   * Auto-appends signature and auto-applies identity labels.
   * Waits for the issue to be indexed by GitHub before returning.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {object} opts - Issue options.
   * @param {string} opts.title - Issue title.
   * @param {string} [opts.body] - Issue body.
   * @param {string[]} [opts.labels] - Additional label names to apply.
   * @returns {Promise<{number: number, title: string, body: string, state: string, author: string, url: string, labels: string[], created: string, updated: string}>}
   * @throws {Error} When hub is not scoped via as().
   */
  async open(repo, opts) {
    this._guard('open');
    log.debug(`open issue: ${repo} title="${opts.title}"`);
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.create({
      owner, repo: name,
      title: opts.title,
      body: this._stamp(opts.body ?? ''),
      labels: this._labels(opts.labels)
    });

    const result = normalize.issue(data);
    const client = this.client;

    // Verify the issue is indexed by the list endpoint before returning
    await this._settle(async function visible() {
      const { data: list } = await client.issues.listForRepo({
        owner, repo: name, state: 'open', per_page: 100
      });
      return list.some(function match(i) { return i.number === result.number; });
    }, `issue #${result.number}`);

    return result;
  }

  /**
   * Post a comment on an issue or PR. Requires scoping via as(identity, role).
   * Auto-appends agent signature.
   * Waits for the comment to be visible before returning.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue or PR number.
   * @param {string} body - Comment body text.
   * @returns {Promise<{id: number, body: string, author: string, created: string}>}
   * @throws {Error} When hub is not scoped via as().
   */
  async comment(repo, number, body) {
    this._guard('comment');
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.issues.createComment({
      owner, repo: name, issue_number: number, body: this._stamp(body)
    });

    const result = normalize.comment(data);
    const client = this.client;

    // Verify the comment is visible in the comments list
    await this._settle(async function visible() {
      const { data: list } = await client.issues.listComments({
        owner, repo: name, issue_number: number
      });
      return list.some(function match(c) { return c.id === data.id; });
    }, `comment #${data.id} on issue #${number}`);

    return result;
  }

  /**
   * List all comments on an issue or PR.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue or PR number.
   * @returns {Promise<Array<{id: number, body: string, author: string, created: string}>>}
   */
  async comments(repo, number) {
    const [owner, name] = this.parse(repo);
    const data = await this.client.paginate(this.client.issues.listComments, {
      owner, repo: name, issue_number: number, per_page: 100
    });
    return data.map(normalize.comment);
  }

  // --- Pull Requests ---

  /**
   * List pull requests for a repository.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {object} [opts] - Filter options.
   * @param {string} [opts.state='open'] - PR state filter ('open', 'closed', 'all').
   * @returns {Promise<Array<{number: number, title: string, body: string, state: string, head: string, base: string, author: string, url: string, labels: string[], merged: boolean, created: string, updated: string}>>}
   */
  async pulls(repo, opts = {}) {
    const [owner, name] = this.parse(repo);
    const data = await this.client.paginate(this.client.pulls.list, {
      owner, repo: name,
      state: opts.state ?? 'open',
      per_page: 100
    });
    return data.map(normalize.pull);
  }

  /**
   * Get a single pull request by number.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Pull request number.
   * @returns {Promise<{number: number, title: string, body: string, state: string, head: string, base: string, author: string, url: string, labels: string[], merged: boolean, created: string, updated: string}>}
   */
  async pull(repo, number) {
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.get({ owner, repo: name, pull_number: number });
    return normalize.pull(data);
  }

  /**
   * Create a new pull request. Requires scoping via as(identity, role).
   * Auto-appends signature and auto-applies identity labels.
   * Waits for the PR to be indexed before returning.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {object} opts - PR options.
   * @param {string} opts.title - PR title.
   * @param {string} [opts.body] - PR description.
   * @param {string} opts.head - Source branch containing changes.
   * @param {string} [opts.base='main'] - Target branch to merge into.
   * @param {string[]} [opts.labels] - Additional label names to apply.
   * @returns {Promise<{number: number, title: string, body: string, state: string, head: string, base: string, author: string, url: string, labels: string[], merged: boolean, created: string, updated: string}>}
   * @throws {Error} When hub is not scoped via as().
   */
  async propose(repo, opts) {
    this._guard('propose');
    log.debug(`propose PR: ${repo} head=${opts.head} base=${opts.base ?? 'main'}`);
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.create({
      owner, repo: name,
      title: opts.title,
      body: this._stamp(opts.body ?? ''),
      head: opts.head,
      base: opts.base ?? 'main'
    });

    // Apply identity + explicit labels to the PR (PRs are issues in GitHub)
    const merged = this._labels(opts.labels);
    if (merged?.length) {
      await this.label(repo, data.number, merged);
    }

    const result = normalize.pull(data);
    const client = this.client;

    // Verify the PR is indexed by the list endpoint before returning
    await this._settle(async function visible() {
      const { data: list } = await client.pulls.list({
        owner, repo: name, state: 'open', per_page: 100
      });
      return list.some(function match(p) { return p.number === result.number; });
    }, `PR #${result.number}`);

    return result;
  }

  /**
   * Merge a pull request.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Pull request number.
   * @param {object} [opts] - Merge options.
   * @param {string} [opts.method='squash'] - Merge method ('merge', 'squash', 'rebase').
   * @returns {Promise<void>}
   */
  async merge(repo, number, opts = {}) {
    const [owner, name] = this.parse(repo);
    await this.client.pulls.merge({
      owner, repo: name, pull_number: number,
      merge_method: opts.method ?? 'squash'
    });
  }

  /**
   * List files changed in a pull request.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Pull request number.
   * @returns {Promise<Array<{filename: string, status: string, additions: number, deletions: number}>>}
   */
  async files(repo, number) {
    const [owner, name] = this.parse(repo);
    const data = await this.client.paginate(this.client.pulls.listFiles, {
      owner, repo: name, pull_number: number, per_page: 100
    });
    return data.map(function normalizeFile(f) {
      return { filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions };
    });
  }

  // --- Reviews ---

  /**
   * Create a review on a pull request. Requires scoping via as(identity, role).
   * Auto-appends agent signature to the review body.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Pull request number.
   * @param {object} opts - Review options.
   * @param {string} [opts.body] - Review body text.
   * @param {string} [opts.event='COMMENT'] - Review event ('APPROVE', 'REQUEST_CHANGES', 'COMMENT').
   * @param {Array<{path: string, body: string, line: number}>} [opts.comments] - Inline review comments.
   * @returns {Promise<{id: number, body: string, state: string, author: string, submitted: string}>}
   * @throws {Error} When hub is not scoped via as().
   */
  async review(repo, number, opts) {
    this._guard('review');
    const [owner, name] = this.parse(repo);
    const { data } = await this.client.pulls.createReview({
      owner, repo: name, pull_number: number,
      body: this._stamp(opts.body ?? ''),
      event: opts.event ?? 'COMMENT',
      comments: opts.comments
    });
    return normalize.review(data);
  }

  /**
   * List all reviews on a pull request.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Pull request number.
   * @returns {Promise<Array<{id: number, body: string, state: string, author: string, submitted: string}>>}
   */
  async reviews(repo, number) {
    const [owner, name] = this.parse(repo);
    const data = await this.client.paginate(this.client.pulls.listReviews, {
      owner, repo: name, pull_number: number, per_page: 100
    });
    return data.map(normalize.review);
  }

  /**
   * Post an inline review comment on a specific file line in a pull request.
   *
   * **Reserved for future line-level review support.** Currently unused in
   * production — the review workflow sends full-PR reviews via `review()`.
   * Will be wired when the review workflow adds inline annotation support.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Pull request number.
   * @param {object} opts - Annotation options.
   * @param {string} opts.body - Comment text.
   * @param {string} opts.path - Relative file path.
   * @param {number} opts.line - Line number in the diff.
   * @param {string} opts.commit - Commit SHA to attach the comment to.
   * @returns {Promise<{id: number, body: string, author: string, created: string}>}
   */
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

  /**
   * Read a file or directory from a repository.
   * Returns a single file object with decoded content, or an array
   * of directory entries when the path is a directory.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {string} path - File or directory path within the repo.
   * @param {object} [opts] - Read options.
   * @param {string} [opts.ref] - Git ref (branch, tag, or SHA) to read from.
   * @returns {Promise<{name: string, path: string, type: string, sha: string, content: string}|Array<{name: string, path: string, type: string, sha: string}>>}
   */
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

  /**
   * Create or update a file in a repository.
   * Automatically detects whether the file exists (for SHA-based updates).
   * Waits for the write to be readable before returning.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {string} path - File path within the repo.
   * @param {object} opts - Write options.
   * @param {string} opts.content - File content (UTF-8 string, base64-encoded internally).
   * @param {string} [opts.message] - Commit message (defaults to "Update {path}").
   * @param {string} [opts.branch] - Target branch.
   * @returns {Promise<{path: string, sha: string}>}
   */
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

    const result = { path: data.content.path, sha: data.content.sha };
    const self = this;

    // Verify the file is readable at its new SHA before returning
    await this._settle(async function readable() {
      const file = await self.read(repo, path, { ref: opts.branch });
      return file.sha === result.sha;
    }, `file ${path}`);

    return result;
  }

  /**
   * List contents of a directory in a repository.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {object} [opts] - Tree options.
   * @param {string} [opts.path=''] - Directory path within the repo.
   * @returns {Promise<Array<{name: string, path: string, type: string, sha: string}>>}
   */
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

  /**
   * Get repository metadata.
   *
   * @param {string} repo - "owner/name" repository.
   * @returns {Promise<{name: string, description: string, default_branch: string, private: boolean, url: string}>}
   */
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

  /**
   * Get branch metadata.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {string} name - Branch name.
   * @returns {Promise<{name: string, sha: string, protected: boolean}>}
   */
  async branch(repo, name) {
    const [owner, repoName] = this.parse(repo);
    const { data } = await this.client.repos.getBranch({ owner, repo: repoName, branch: name });
    return { name: data.name, sha: data.commit.sha, protected: data.protected };
  }

  /**
   * Create a new branch from an existing branch or the default branch.
   * Waits for the branch to be visible via the API before returning.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {object} opts - Fork options.
   * @param {string} opts.name - New branch name.
   * @param {string} [opts.from] - Source branch name (defaults to repo's default branch).
   * @returns {Promise<{name: string, sha: string}>}
   */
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

    const self = this;
    const branchName = opts.name;

    // Verify the branch is visible via the branches endpoint
    await this._settle(async function visible() {
      return self.branch(repo, branchName);
    }, `branch ${branchName}`);

    return { name: opts.name, sha };
  }

  // --- Labels ---

  /**
   * Add labels to an issue or pull request.
   *
   * @param {string} repo - "owner/name" repository.
   * @param {number} number - Issue or PR number.
   * @param {string[]} labels - Label names to add.
   * @returns {Promise<void>}
   */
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
   * Requires scoping via as(identity, role). Auto-appends signature.
   *
   * @param {string} boardId - Project V2 node ID.
   * @param {object} opts
   * @param {string} opts.title - Draft title.
   * @param {string} [opts.body] - Draft body.
   * @returns {Promise<{id: string}>}
   * @throws {Error} When hub is not scoped via as().
   */
  async draft(boardId, opts) {
    this._guard('draft');
    const mutation = `mutation($projectId: ID!, $title: String!, $body: String) {
      addProjectV2DraftIssue(input: { projectId: $projectId, title: $title, body: $body }) {
        projectItem { id }
      }
    }`;

    const result = await this.client.graphql(mutation, {
      projectId: boardId,
      title: opts.title,
      body: this._stamp(opts.body ?? '')
    });

    const created = { id: result.addProjectV2DraftIssue.projectItem.id };
    const self = this;

    // GraphQL project boards are especially slow to settle — use a
    // longer base delay to avoid burning API quota on retries.
    await this._settle(async function visible() {
      const list = await self.drafts(boardId);
      return list.some(function match(d) { return d.id === created.id; });
    }, `draft ${created.id}`, { base: 500 });

    return created;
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
    // Fetch the draft content by node ID directly — avoids the list
    // endpoint which suffers from severe GraphQL eventual consistency
    // delays (30-60s+ for Projects V2 items).
    const self = this;
    let target;

    await this._settle(async function fetchDraft() {
      const query = `query($id: ID!) {
        node(id: $id) {
          ... on ProjectV2Item {
            id
            content {
              ... on DraftIssue { title body }
              __typename
            }
          }
        }
      }`;
      const result = await self.client.graphql(query, { id: draftId });
      const content = result.node?.content;
      if (content?.__typename !== 'DraftIssue') return false;
      target = { id: draftId, title: content.title, body: content.body ?? '' };
      return true;
    }, `promote draft ${draftId}`);

    if (!target) throw new Error(`Draft "${draftId}" not found after retries`);

    // Create a real issue directly — the draft body already carries the
    // original author's signature, so we bypass open() to avoid double-stamping
    // and the scoping guard (promote is an infrastructure/conversion method).
    const [owner, name] = this.parse(repo);
    const { data: issueData } = await this.client.issues.create({
      owner, repo: name,
      title: target.title,
      body: target.body
    });
    const issue = normalize.issue(issueData);

    // Wait for the issue to be indexed
    const client = this.client;
    await this._settle(async function visible() {
      const { data: list } = await client.issues.listForRepo({
        owner, repo: name, state: 'open', per_page: 100
      });
      return list.some(function match(i) { return i.number === issue.number; });
    }, `promoted issue #${issue.number}`);

    // Add the issue to the project board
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

}
