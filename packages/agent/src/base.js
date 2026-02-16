import { EventEmitter } from 'node:events';
import { logger } from 'loreli/log';

const log = logger('agent');

/**
 * Valid agent states and their allowed transitions.
 *
 * Agent states parallel Session states but include `idle` as the
 * pre-spawn state. The graph prevents impossible transitions like
 * `dormant -> working`.
 *
 * @type {Record<string, Set<string>>}
 */
const AGENT_TRANSITIONS = {
  idle: new Set(['spawned', 'dormant']),
  spawned: new Set(['working', 'standby', 'dormant']),
  working: new Set(['standby', 'reviewing', 'awaiting_human', 'dormant']),
  standby: new Set(['working', 'reviewing', 'awaiting_human', 'dormant']),
  reviewing: new Set(['working', 'standby', 'awaiting_human', 'dormant']),
  awaiting_human: new Set(['working', 'standby', 'dormant']),
  dormant: new Set(['spawned'])
};

/**
 * Abstract base class for all agent backends.
 *
 * Transport-agnostic: a tmux-backed agent maintains a persistent pane,
 * a future SDK-backed agent holds an open API session. Both satisfy
 * the same interface.
 *
 * @extends EventEmitter
 */
export class Agent extends EventEmitter {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity (from loreli/identity).
   * @param {string} opts.role - Agent role ('planner' | 'action' | 'reviewer').
   * @param {string} opts.cwd - Working directory for the agent.
   */
  constructor({ identity, role, cwd }) {
    super();

    /** @type {object} Agent identity. */
    this.identity = identity;

    /** @type {string} Agent role. */
    this.role = role;

    /** @type {string} Working directory. */
    this.cwd = cwd;

    /** @type {string} Current agent state. */
    this._state = 'idle';
  }

  /**
   * Current agent state.
   *
   * @type {string} idle | spawned | working | standby | reviewing | dormant
   */
  get state() {
    return this._state;
  }

  /**
   * Start the agent process.
   *
   * @returns {Promise<void>}
   * @throws {Error} Must be overridden by subclass.
   */
  async spawn() {
    throw new Error('spawn: not implemented — subclass must override');
  }

  /**
   * Deliver work/instructions to the running agent.
   *
   * @param {string} _message - The message to send.
   * @returns {Promise<void>}
   * @throws {Error} Must be overridden by subclass.
   */
  async send(_message) {
    throw new Error('send: not implemented — subclass must override');
  }

  /**
   * Graceful shutdown of the agent.
   *
   * @returns {Promise<void>}
   * @throws {Error} Must be overridden by subclass.
   */
  async stop() {
    throw new Error('stop: not implemented — subclass must override');
  }

  /**
   * Read latest output from the agent.
   *
   * @returns {Promise<string>}
   * @throws {Error} Must be overridden by subclass.
   */
  async capture() {
    throw new Error('capture: not implemented — subclass must override');
  }

  /**
   * Check whether a transition to the given state is valid.
   *
   * @param {string} next - Target state to check.
   * @returns {boolean} True if the transition is allowed.
   */
  canTransition(next) {
    return AGENT_TRANSITIONS[this._state]?.has(next) ?? false;
  }

  /**
   * Transition to a new state, emitting a 'state' event.
   * Validates the transition against AGENT_TRANSITIONS to prevent
   * impossible state changes.
   *
   * @param {string} next - The new state.
   * @throws {Error} If the transition is invalid.
   */
  transition(next) {
    const prev = this._state;

    const allowed = AGENT_TRANSITIONS[prev];
    if (!allowed?.has(next)) {
      const valid = allowed ? [...allowed].join(', ') || 'none (terminal)' : 'unknown';
      throw new Error(`Invalid agent transition: "${prev}" -> "${next}". Allowed: ${valid}`);
    }

    this._state = next;
    log.debug(`${this.identity?.name ?? '?'}: ${prev} -> ${next}`);
    this.emit('state', { prev, next, identity: this.identity });
  }
}
