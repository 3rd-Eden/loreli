import { execFile as execFileCb } from 'node:child_process';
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
   * Run a CLI binary and return its stdout.
   *
   * Shared subprocess execution for all backend `oneshot()` methods.
   * Each backend calls this with its own binary, args, and env vars.
   *
   * When `input` is provided it is written to the child's stdin and
   * the stream is closed. CLI tools like `claude -p` and
   * `cursor-agent -p` expect their prompt on stdin — passing it as
   * a positional argument causes the process to block indefinitely
   * waiting for piped input that never arrives.
   *
   * @param {string} binary - CLI binary name (e.g. 'claude', 'codex').
   * @param {string[]} args - Command-line arguments.
   * @param {object} [vars] - Additional environment variables.
   * @param {number} [timeout=60000] - Max execution time in ms.
   * @param {string} [input] - Text to write to stdin before closing.
   * @returns {Promise<string>} Trimmed stdout.
   */
  static _exec(binary, args, vars, timeout, input) {
    return new Promise(function run(resolve, reject) {
      const child = execFileCb(binary, args, {
        env: { ...process.env, ...vars },
        timeout: timeout ?? 60000,
        maxBuffer: 1024 * 1024
      }, function done(err, stdout, stderrOutput) {
        if (err) {
          const code = err.code ?? 'none';
          const signal = err.signal ?? 'none';
          const killed = Boolean(err.killed);
          const stderr = String(err.stderr ?? stderrOutput ?? '').slice(0, 200);
          const wrapped = Object.assign(
            new Error(`${binary} failed (code=${code}, signal=${signal}, killed=${killed}): ${stderr}`),
            {
              cause: err,
              code: err.code,
              signal: err.signal,
              killed: err.killed,
              stderr: err.stderr
            }
          );
          return reject(wrapped);
        }
        resolve(stdout.trim());
      });

      if (input != null) {
        child.stdin.write(input);
        child.stdin.end();
      }
    });
  }

  /**
   * One-shot LLM call via the CLI's non-interactive mode.
   *
   * Backends override this with their own binary, flags, model
   * resolution, and env var collection. The base implementation
   * throws to signal that the backend has not implemented it.
   *
   * @param {string} _prompt - Text prompt to send.
   * @param {object} [_opts] - Options (model, config, timeout).
   * @returns {Promise<string>} LLM response text.
   */
  static async oneshot(_prompt, _opts) {
    throw new Error('Backend does not support oneshot — override static oneshot()');
  }

  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {string} opts.command - CLI command to execute in the pane.
   * @param {string} [opts.session='loreli'] - Tmux session name.
   */
  constructor(opts) {
    super(opts);

    /** @type {string} CLI command to execute. */
    this.command = opts.command;

    /** @type {string} Tmux session name. */
    this.session = opts.session ?? 'loreli';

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
   * Backends that need custom behavior (e.g. Claude dialog navigation,
   * Codex readiness detection) override this method but follow the
   * same pattern via {@link CliAgent#_launch}.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const cmd = this._shell(`exec ${this.command}`);
    this.paneId = await this._launch(cmd);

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
   * Sets `remain-on-exit` on every pane so dead process output is
   * preserved for diagnosis. Backend subclasses override spawn() but
   * all call _launch(), so this is the single point of enforcement.
   *
   * @param {string} command - Shell command string.
   * @returns {Promise<string>} The assigned pane ID.
   */
  async _launch(command) {
    let paneId;
    if (!await this.tmux.has(this.session)) {
      paneId = await this.tmux.create(this.session, { cwd: this.cwd, command });
    } else {
      paneId = await this.tmux.window(this.session, { cwd: this.cwd, command });
    }

    await this.tmux.set(paneId, 'remain-on-exit', 'on');
    return paneId;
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

    if (this.state !== 'dormant') this.transition('dormant');
  }
}
