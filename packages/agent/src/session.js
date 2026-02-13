/**
 * Tracks an active agent's runtime state.
 *
 * Sessions are persisted to disk so agents survive orchestrator shutdown.
 * State transitions are recorded with timestamps for activity tracking.
 */
export class Session {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity object.
   * @param {string} opts.role - Agent role ('planner' | 'action' | 'reviewer').
   * @param {string} opts.backend - Backend name ('claude', 'codex', etc.).
   * @param {string} [opts.paneId] - Tmux pane ID.
   * @param {number} [opts.pid] - Process ID.
   * @param {string} [opts.repo] - Target repository (owner/name).
   */
  constructor({ identity, role, backend, paneId, pid, repo }) {
    /** @type {object} Agent identity. */
    this.identity = identity;

    /** @type {string} Agent role. */
    this.role = role;

    /** @type {string} Backend name. */
    this.backend = backend;

    /** @type {string|null} Tmux pane ID. */
    this.paneId = paneId ?? null;

    /** @type {number|null} Process ID. */
    this.pid = pid ?? null;

    /** @type {string|null} Target repository. */
    this.repo = repo ?? null;

    /** @type {string} Current state. */
    this.state = 'spawned';

    /** @type {string} When the session started. */
    this.startedAt = new Date().toISOString();

    /** @type {string} Last activity timestamp. */
    this.lastActivity = this.startedAt;

    /** @type {number|null} Claimed issue number. */
    this.claimedIssue = null;

    /** @type {string[]} Human reviewers assigned during the merge gate. */
    this.reviewers = [];

    /** @type {Array<{name: string, provider: string, timestamp: string}>} Agent approval records. */
    this.agentApprovals = [];

    /** @type {string|null} ISO timestamp when human gate was activated. */
    this.gatedAt = null;
  }

  /**
   * Transition to a new state, updating the lastActivity timestamp.
   *
   * @param {string} next - New state (spawned | working | standby | reviewing | awaiting_human | dormant).
   */
  transition(next) {
    this.state = next;
    this.lastActivity = new Date().toISOString();
  }

  /**
   * Serialize the session to a plain object for JSON storage.
   *
   * @returns {object} Plain object representation.
   */
  toJSON() {
    return {
      identity: this.identity,
      role: this.role,
      backend: this.backend,
      paneId: this.paneId,
      pid: this.pid,
      repo: this.repo,
      state: this.state,
      startedAt: this.startedAt,
      lastActivity: this.lastActivity,
      claimedIssue: this.claimedIssue,
      reviewers: this.reviewers,
      agentApprovals: this.agentApprovals,
      gatedAt: this.gatedAt
    };
  }

}
