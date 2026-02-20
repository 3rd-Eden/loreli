import { Tmux } from 'loreli/tmux';
import { Agent } from './base.js';
import { inline } from './models.js';
import { logger } from 'loreli/log';

const log = logger('agent');

/**
 * CLI-backed agent that runs inside a tmux pane.
 *
 * Each agent gets its own window in the loreli tmux session.
 * Commands are passed directly to tmux as shell strings —
 * no launcher scripts on disk. Tmux handles working directory
 * via its `-c` flag, and env vars are inlined as `export K='V' && ...`.
 *
 * Backends override `buildCommand()` (via constructor) for their
 * specific CLI flags, and optionally override `spawn()` and
 * `_navigate()` for custom readiness detection.
 *
 * Backends that need workspace scaffolding (config files, hooks,
 * token propagation) override the static `scaffold()` method to
 * return a declarative descriptor consumed by `workspace.prepare()`.
 *
 * @extends Agent
 */
export class CliAgent extends Agent {
  /**
   * Return a scaffold descriptor for this backend's workspace needs.
   *
   * Each CLI backend overrides this to declare the config files,
   * hooks, and additional files it needs written into the agent's
   * working directory. Workspace code writes them generically —
   * no backend-specific knowledge required.
   *
   * @param {object} [context] - Agent context for env/token injection.
   * @param {string} [context.session] - Session ID.
   * @param {string} [context.agent] - Agent identity name.
   * @param {string} [context.repo] - Target repository (owner/name).
   * @param {string} [context.home] - Loreli home directory.
   * @param {string} [context.token] - GitHub token.
   * @param {string[]} [context.denied] - Commands to block.
   * @returns {object|null} Scaffold descriptor or null if no scaffolding needed.
   * @property {Array<{path: string, content: string, marker: string, format: string}>} configs - Config files.
   * @property {Array<{path: string, key: string, entry: object, marker: string, defaults?: object}>} hooks - Hook entries to merge.
   * @property {Array<{path: string, content: string, mode?: number}>} files - Additional files (e.g. .git/loreli.env).
   */
  static scaffold() {
    return null;
  }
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
   * Spawn the agent in a tmux window.
   *
   * Builds an inline shell command with env exports and passes it
   * directly to tmux — no launcher scripts written to disk.
   *
   *  1. If the session doesn't exist, create it with the command as the
   *     initial window (no garbage default window — tmux auto-destroys
   *     the session when all windows die)
   *  2. If the session already exists, add a new window
   *  3. Transition to `spawned` state
   *
   * Backends that need custom behavior (e.g. Codex one-shot, Claude
   * dialog navigation) override this method but follow the same pattern
   * via {@link CliAgent#_launch}.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const cmd = this._shell(`exec ${this.command}`);

    if (this.oneshot) {
      // One-shot backends exit quickly. Setting remain-on-exit after
      // launch is a race — the pane can be destroyed before the option
      // takes effect. Instead, create a bare shell, set remain-on-exit,
      // then send the command. This guarantees the pane survives exit.
      this.paneId = await this._launch('/bin/sh');
      await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
      await this.tmux.send(this.paneId, cmd);
    } else {
      this.paneId = await this._launch(cmd);
      await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    }

    log.info(`spawning ${this.identity?.name ?? '?'} in pane ${this.paneId}: ${this.command}`);
    this.transition('spawned');
  }

  /**
   * Build an inline shell command string with optional env exports.
   *
   * Joins `export K='V'` statements with ` && ` and appends the body.
   * No files written to disk — the string is passed directly to tmux
   * which runs it via `/bin/sh -c`.
   *
   * @param {string} body - Shell command to execute.
   * @param {object} [vars] - Environment variables to export.
   * @returns {string} Complete shell command string.
   */
  _shell(body, vars) {
    const exports = inline(vars);
    return exports ? `${exports} && ${body}` : body;
  }

  /**
   * Launch a command in the tmux session.
   *
   * When the session does not exist, the command becomes the initial
   * window — no empty default window is created. This lets tmux
   * auto-destroy the session when all windows die, preventing orphans.
   *
   * When the session already exists, a new window is added.
   *
   * @param {string} command - Shell command string.
   * @returns {Promise<string>} The assigned pane ID.
   */
  async _launch(command) {
    if (!await this.tmux.has(this.session)) {
      return this.tmux.create(this.session, { cwd: this.cwd, command });
    }
    return this.tmux.window(this.session, { cwd: this.cwd, command });
  }

  /**
   * Send a message to the agent's tmux pane.
   *
   * @param {string} message - Text to send via tmux send-keys.
   * @returns {Promise<void>}
   */
  async send(message) {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');
    if (this.canTransition('working')) this.transition('working');
    await this.tmux.send(this.paneId, message);
  }

  /**
   * Capture the current output of the agent's tmux pane.
   *
   * @param {number} [lines] - Number of history lines to capture.
   * @returns {Promise<string>} Captured terminal output.
   */
  async capture(lines) {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');
    return this.tmux.capture(this.paneId, lines);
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

    // Idempotent: skip transition when already dormant so kill() can
    // safely call stop() on agents that went dormant via relay().
    if (this.state !== 'dormant') this.transition('dormant');
  }
}
