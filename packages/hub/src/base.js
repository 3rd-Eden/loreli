/**
 * Abstract base class defining all git-hosting operations Loreli needs.
 *
 * Subclasses (GitHubHub, future GitLabHub) implement each method
 * using their provider's API client. Methods are organized by domain:
 * Issues, Pull Requests, Reviews, Contents, Repository, Labels, Projects.
 *
 * Convention: `repo` is always an "owner/name" string.
 *
 * Identity scoping: call `hub.as(identity, role)` to get a scoped
 * instance that auto-appends agent signatures to all written content.
 */
export class BaseHub {
  /**
   * @param {string} _repo
   * @param {object} [_opts]
   * @throws {Error} Always — subclass must override.
   */
  async issues(_repo, _opts) { throw new Error('issues: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async issue(_repo, _number) { throw new Error('issue: not implemented'); }

  /** @param {string} _repo @param {object} _opts */
  async open(_repo, _opts) { throw new Error('open: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {object} _fields */
  async update(_repo, _number, _fields) { throw new Error('update: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {string} _body */
  async comment(_repo, _number, _body) { throw new Error('comment: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async comments(_repo, _number) { throw new Error('comments: not implemented'); }

  // Pull Requests
  /** @param {string} _repo @param {object} [_opts] */
  async pulls(_repo, _opts) { throw new Error('pulls: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async pull(_repo, _number) { throw new Error('pull: not implemented'); }

  /** @param {string} _repo @param {object} _opts */
  async propose(_repo, _opts) { throw new Error('propose: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {object} [_opts] */
  async merge(_repo, _number, _opts) { throw new Error('merge: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async closePull(_repo, _number) { throw new Error('closePull: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async files(_repo, _number) { throw new Error('files: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {number} [_maxBytes] */
  async diff(_repo, _number, _maxBytes) { throw new Error('diff: not implemented'); }

  // Reviews
  /** @param {string} _repo @param {number} _number @param {object} _opts */
  async review(_repo, _number, _opts) { throw new Error('review: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async reviews(_repo, _number) { throw new Error('reviews: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {object} _opts */
  async annotate(_repo, _number, _opts) { throw new Error('annotate: not implemented'); }

  // Contents
  /** @param {string} _repo @param {string} _path @param {object} [_opts] */
  async read(_repo, _path, _opts) { throw new Error('read: not implemented'); }

  /** @param {string} _repo @param {string} _path @param {object} _opts */
  async write(_repo, _path, _opts) { throw new Error('write: not implemented'); }

  /** @param {string} _repo @param {object} [_opts] */
  async tree(_repo, _opts) { throw new Error('tree: not implemented'); }

  // Repository
  /** @param {string} _repo */
  async repo(_repo) { throw new Error('repo: not implemented'); }

  /** @param {string} _repo @param {string} _name */
  async branch(_repo, _name) { throw new Error('branch: not implemented'); }

  /** @param {string} _repo @param {object} _opts */
  async fork(_repo, _opts) { throw new Error('fork: not implemented'); }

  // Rate Limits
  /**
   * Get current rate limit information.
   *
   * @returns {{remaining: number|null, limit: number|null, reset: string|null, used: number|null, ratio: number|null}}
   */
  rates() { return { remaining: null, limit: null, used: null, reset: null, ratio: null }; }

  // Labels
  /** @param {string} _repo @param {number} _number @param {string[]} _labels */
  async label(_repo, _number, _labels) { throw new Error('label: not implemented'); }

  /** @param {string} _repo */
  async labels(_repo) { throw new Error('labels: not implemented'); }

  /** @param {string} _repo @param {Array<{name: string, color: string, description?: string}>} _labels */
  async ensure(_repo, _labels) { throw new Error('ensure: not implemented'); }

  // Discussions (planning)
  /** @param {string} _repo @param {string} _name */
  async category(_repo, _name) { throw new Error('category: not implemented'); }

  /** @param {string} _repo @param {object} _opts */
  async discuss(_repo, _opts) { throw new Error('discuss: not implemented'); }

  /** @param {string} _repo @param {string} _categoryId */
  async discussions(_repo, _categoryId) { throw new Error('discussions: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async discussion(_repo, _number) { throw new Error('discussion: not implemented'); }

  /** @param {string} _discussionId */
  async discussionComments(_discussionId) { throw new Error('discussionComments: not implemented'); }

  /** @param {string} _discussionId @param {string} _body */
  async discussionComment(_discussionId, _body) { throw new Error('discussionComment: not implemented'); }

  /** @param {string} _discussionId @param {object} _opts */
  async updateDiscussion(_discussionId, _opts) { throw new Error('updateDiscussion: not implemented'); }

  /** @param {string} _discussionId */
  async closeDiscussion(_discussionId) { throw new Error('closeDiscussion: not implemented'); }

  /** @param {string} _discussionId */
  async deleteDiscussion(_discussionId) { throw new Error('deleteDiscussion: not implemented'); }

  // Search & Commits
  /** @param {string} _repo @param {string} _sha */
  async associatedPulls(_repo, _sha) { throw new Error('associatedPulls: not implemented'); }

  /** @param {string} _repo @param {string} _query */
  async searchIssues(_repo, _query) { throw new Error('searchIssues: not implemented'); }

  // Sub-issues
  /** @param {string} _repo @param {number} _parent @param {number} _childId */
  async sub(_repo, _parent, _childId) { throw new Error('sub: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async subs(_repo, _number) { throw new Error('subs: not implemented'); }

  // Human In The Loop (HITL)
  /** @param {string} _repo @param {number} _number @param {string[]} _usernames */
  async assign(_repo, _number, _usernames) { throw new Error('assign: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {string[]} _usernames */
  async request(_repo, _number, _usernames) { throw new Error('request: not implemented'); }
}
