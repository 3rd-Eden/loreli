/**
 * Valid session states.
 *
 * @type {Set<string>}
 */
export const STATES = new Set([
  'spawned', 'working', 'standby', 'reviewing', 'awaiting_hitl', 'dormant'
]);

/**
 * Explicit state transition map.
 *
 * Each key is a current state, and the value is a Set of states
 * it can transition to. Transitions not in this map are rejected.
 *
 * Inspired by claude-code-teams-mcp's `_STATUS_ORDER` pattern, but
 * using an explicit graph instead of linear ordering because agent
 * states have branching paths (e.g. working -> awaiting_hitl vs
 * working -> dormant).
 *
 * @type {Record<string, Set<string>>}
 */
export const TRANSITIONS = {
  spawned: new Set(['working', 'standby', 'dormant']),
  working: new Set(['standby', 'reviewing', 'awaiting_hitl', 'dormant']),
  standby: new Set(['working', 'reviewing', 'awaiting_hitl', 'dormant']),
  reviewing: new Set(['working', 'standby', 'awaiting_hitl', 'dormant']),
  awaiting_hitl: new Set(['working', 'standby', 'dormant']),
  dormant: new Set([])
};

/**
 * Tracks an active agent's runtime state.
 *
 * Sessions are persisted to disk so agents survive orchestrator shutdown.
 * State transitions are validated against the TRANSITIONS map to catch
 * bugs where agents are reactivated without proper re-initialization.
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

    /** @type {object|null} Dynamic task context from latest dispatch. */
    this.task = null;

    /** @type {string[]} Human reviewers assigned during HITL. */
    this.reviewers = [];

    /** @type {Array<{name: string, provider: string, timestamp: string}>} Agent approval records. */
    this.agentApprovals = [];

    /** @type {string|null} ISO timestamp when HITL was activated. */
    this.hitlAt = null;

    /**
     * Token usage accumulator for the current task.
     * Reset when a new task is assigned via dispatch.
     *
     * @type {{ input: number, output: number, model: string|null }}
     */
    this.usage = { input: 0, output: 0, model: null };
  }

  /**
   * Transition to a new state with validation.
   *
   * Validates the transition against the TRANSITIONS map. Invalid
   * transitions throw an error to catch bugs where agents are moved
   * to impossible states (e.g. dormant -> working without re-spawn).
   *
   * @param {string} next - New state (spawned | working | standby | reviewing | awaiting_hitl | dormant).
   * @throws {Error} If the transition is invalid.
   */
  transition(next) {
    if (!STATES.has(next)) {
      throw new Error(`Invalid state: "${next}". Valid: ${[...STATES].join(', ')}`);
    }

    const allowed = TRANSITIONS[this.state];
    if (!allowed?.has(next)) {
      throw new Error(
        `Invalid transition: "${this.state}" -> "${next}". ` +
        `Allowed from "${this.state}": ${allowed ? [...allowed].join(', ') || 'none (terminal)' : 'unknown'}`
      );
    }

    this.state = next;
    this.lastActivity = new Date().toISOString();
  }

  /**
   * Check whether a transition to the given state is valid.
   *
   * @param {string} next - Target state to check.
   * @returns {boolean} True if the transition is allowed.
   */
  canTransition(next) {
    return TRANSITIONS[this.state]?.has(next) ?? false;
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
      task: this.task,
      reviewers: this.reviewers,
      agentApprovals: this.agentApprovals,
      hitlAt: this.hitlAt,
      usage: this.usage
    };
  }

}
