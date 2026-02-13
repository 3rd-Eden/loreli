import { EventEmitter } from 'node:events';
import { logger } from '../../log/src/index.js';

const log = logger('agent');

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
   * Transition to a new state, emitting a 'state' event.
   *
   * @param {string} next - The new state.
   */
  transition(next) {
    const prev = this._state;
    this._state = next;
    log.debug(`${this.identity?.name ?? '?'}: ${prev} -> ${next}`);
    this.emit('state', { prev, next, identity: this.identity });
  }
}
