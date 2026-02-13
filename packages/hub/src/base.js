/**
 * Abstract base class defining all git-hosting operations Loreli needs.
 *
 * Subclasses (GitHubHub, future GitLabHub) implement each method
 * using their provider's API client. Methods are organized by domain:
 * Issues, Pull Requests, Reviews, Contents, Repository, Labels, Projects.
 *
 * Convention: `repo` is always an "owner/name" string.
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
  async files(_repo, _number) { throw new Error('files: not implemented'); }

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

  // Projects (planning boards)
  /** @param {string} _repo @param {string} _title */
  async board(_repo, _title) { throw new Error('board: not implemented'); }

  /** @param {string} _board */
  async drafts(_board) { throw new Error('drafts: not implemented'); }

  /** @param {string} _board @param {object} _opts */
  async draft(_board, _opts) { throw new Error('draft: not implemented'); }

  /** @param {string} _board @param {string} _draftId */
  async promote(_board, _draftId) { throw new Error('promote: not implemented'); }

  /** @param {string} _board @param {string} _itemId */
  async archive(_board, _itemId) { throw new Error('archive: not implemented'); }

  // Convenience methods (composed from the base interface)
  /** @param {string} _repo @param {number} _number @param {object} _identity */
  async claim(_repo, _number, _identity) { throw new Error('claim: not implemented'); }

  /** @param {string} _repo @param {number} _number */
  async claimant(_repo, _number) { throw new Error('claimant: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {object} _identity */
  async signoff(_repo, _number, _identity) { throw new Error('signoff: not implemented'); }

  // Human merge gate
  /** @param {string} _repo @param {number} _number @param {string[]} _usernames */
  async assign(_repo, _number, _usernames) { throw new Error('assign: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {string[]} _usernames */
  async request(_repo, _number, _usernames) { throw new Error('request: not implemented'); }

  /** @param {string} _repo @param {number} _number @param {string} _since */
  async pending(_repo, _number, _since) { throw new Error('pending: not implemented'); }

  /** @param {string} _repo */
  async discover(_repo) { throw new Error('discover: not implemented'); }

  /** @param {string} _repo @param {object[]} _files */
  async scaffold(_repo, _files) { throw new Error('scaffold: not implemented'); }
}
