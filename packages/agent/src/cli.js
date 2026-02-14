import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Tmux } from 'loreli/tmux';
import { Agent } from './base.js';
import { logger } from 'loreli/log';

const log = logger('agent');

/**
 * CLI-backed agent that runs inside a tmux pane.
 *
 * Each agent gets its own window in the loreli tmux session.
 * The base class provides a shared launcher-script spawn pattern:
 * write a `/bin/sh` script that `exec`s the command, then start it
 * via `tmux new-window`. This bypasses the user's login shell
 * (`.zshrc`, etc.) and its initialization prompts.
 *
 * Backends override `buildCommand()` (via constructor) for their
 * specific CLI flags, and optionally override `spawn()` and
 * `_navigate()` for custom readiness detection.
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
   * Spawn the agent using a launcher script in a tmux window.
   *
   * The launcher script pattern avoids the user's login shell entirely:
   *  1. Write a `/bin/sh` script that `cd`s to cwd and `exec`s the command
   *  2. If the session doesn't exist, create it with the script as the
   *     initial window (no garbage default window — tmux auto-destroys
   *     the session when all windows die)
   *  3. If the session already exists, add a new window
   *  4. Transition to `spawned` state
   *
   * Backends that need custom behavior (e.g. Codex one-shot, Claude
   * dialog navigation) override this method but follow the same pattern
   * via {@link CliAgent#_launch}.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const script = await this._script(`exec ${this.command}`);
    this.paneId = await this._launch(script);

    // One-shot backends need remain-on-exit to capture output after exit
    if (this.oneshot) {
      await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    }

    log.info(`spawning ${this.identity?.name ?? '?'} in pane ${this.paneId}: ${this.command}`);
    this.transition('spawned');
  }

  /**
   * Write a launcher script to the agent's working directory.
   *
   * @param {string} body - Shell commands to include after `cd`.
   * @param {string} [exports=''] - Environment variable export lines.
   * @returns {Promise<string>} Absolute path to the script.
   */
  async _script(body, exports = '') {
    const path = join(this.cwd, `.loreli-launch-${Date.now()}.sh`);
    await writeFile(path,
      `#!/bin/sh\ncd '${this.cwd}'\n${exports}${body}\n`,
      { mode: 0o755 }
    );
    return path;
  }

  /**
   * Launch a script in the tmux session.
   *
   * When the session does not exist, the script becomes the initial
   * window — no empty default window is created. This lets tmux
   * auto-destroy the session when all windows die, preventing orphans.
   *
   * When the session already exists, a new window is added.
   *
   * @param {string} script - Absolute path to the launcher script.
   * @returns {Promise<string>} The assigned pane ID.
   */
  async _launch(script) {
    if (!await this.tmux.has(this.session)) {
      return this.tmux.create(this.session, { cwd: this.cwd, command: script });
    }
    return this.tmux.window(this.session, { cwd: this.cwd, command: script });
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
   * Kill the agent's tmux pane and reap the session if it is now empty.
   *
   * After removing the pane, checks whether the session still has any
   * remaining panes. If not, the session is killed — this prevents
   * orphaned sessions from accumulating when all agents have stopped.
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

      // Reap the session when this was the last pane — prevents orphans
      try {
        const remaining = await this.tmux.panes(this.session);
        if (remaining.length === 0) {
          log.info(`session "${this.session}" is empty — reaping`);
          await this.tmux.kill(this.session);
        }
      } catch { /* session may already be gone (tmux auto-destroyed it) */ }
    }
    this.transition('dormant');
  }
}
