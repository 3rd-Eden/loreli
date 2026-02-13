import { Tmux } from '../../tmux/src/index.js';
import { Agent } from './base.js';
import { logger } from '../../log/src/index.js';

const log = logger('agent');

/**
 * CLI-backed agent that runs inside a tmux pane.
 *
 * Each agent gets its own pane in the loreli tmux session.
 * Interactive backends (Claude) stay running; one-shot backends (Codex)
 * run a command and exit, with the pane kept alive for output capture.
 *
 * @extends Agent
 */
export class CliAgent extends Agent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {string} opts.command - CLI command to execute in the pane.
   * @param {string} [opts.session='loreli'] - Tmux session name.
   * @param {boolean} [opts.oneshot=false] - Whether this is a one-shot backend.
   */
  constructor(opts) {
    super(opts);

    /** @type {string} CLI command to execute. */
    this.command = opts.command;

    /** @type {string} Tmux session name. */
    this.session = opts.session ?? 'loreli';

    /** @type {boolean} Whether this is a one-shot backend. */
    this.oneshot = opts.oneshot ?? false;

    /** @type {Tmux} Tmux instance. */
    this.tmux = new Tmux();

    /** @type {string|null} Assigned tmux pane ID. */
    this.paneId = null;
  }

  /**
   * Spawn the agent in a new tmux pane.
   *
   * Creates the loreli session if it doesn't exist, splits a new pane,
   * and sends the CLI command. For one-shot backends, sets remain-on-exit
   * so output can be captured after the process exits.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    // Ensure the loreli session exists
    if (!await this.tmux.has(this.session)) {
      await this.tmux.create(this.session);
    }

    this.paneId = await this.tmux.split(this.session, { cwd: this.cwd });

    // One-shot backends need remain-on-exit to capture output after exit
    if (this.oneshot) {
      await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    }

    log.info(`spawning ${this.identity?.name ?? '?'} in pane ${this.paneId}: ${this.command}`);
    await this.tmux.send(this.paneId, this.command);
    this.transition('spawned');
  }

  /**
   * Send a message to the agent's tmux pane.
   *
   * @param {string} message - Text to send via tmux send-keys.
   * @returns {Promise<void>}
   */
  async send(message) {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');
    await this.tmux.send(this.paneId, message);
  }

  /**
   * Capture the current output of the agent's tmux pane.
   *
   * @returns {Promise<string>} Captured terminal output.
   */
  async capture() {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');
    return this.tmux.capture(this.paneId);
  }

  /**
   * Check if the agent's tmux pane is still alive.
   *
   * @returns {Promise<boolean>}
   */
  async alive() {
    if (!this.paneId) return false;
    return this.tmux.alive(this.paneId);
  }

  /**
   * Kill the agent's tmux pane.
   *
   * @returns {Promise<void>}
   */
  async stop() {
    log.info(`stopping ${this.identity?.name ?? '?'} pane=${this.paneId}`);
    if (this.paneId) {
      try {
        await this.tmux.killPane(this.paneId);
      } catch { /* pane may already be dead */ }
      this.paneId = null;
    }
    this.transition('dormant');
  }
}
