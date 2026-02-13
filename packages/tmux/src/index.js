import { execFile as execFileCb, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

/**
 * Clean, modern, ESM Node.js wrapper for tmux with pane-level control.
 *
 * Every method maps ~1:1 to a tmux CLI command using `node:child_process`.
 * Zero npm dependencies.
 *
 * @example
 * ```js
 * import { Tmux } from 'loreli/tmux';
 *
 * const tmux = new Tmux();
 * await tmux.create('my-session');
 * const paneId = await tmux.split('my-session', { cwd: '/tmp' });
 * await tmux.send(paneId, 'echo hello');
 * const output = await tmux.capture(paneId);
 * ```
 */
export class Tmux {
  /**
   * Check whether tmux is available on PATH without throwing.
   *
   * @returns {boolean} True if the tmux binary is reachable.
   */
  static available() {
    try {
      execFileSync('which', ['tmux'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Execute a tmux command and return trimmed stdout.
   *
   * @param {string[]} args - Arguments to pass to the tmux binary.
   * @returns {Promise<string>} Trimmed stdout from the command.
   * @throws {Error} When the tmux command exits with non-zero status.
   */
  async exec(args) {
    try {
      const { stdout } = await execFile('tmux', args);
      return stdout.trimEnd();
    } catch (err) {
      throw new Error(err.stderr?.trim() || err.message);
    }
  }

  /**
   * Create a new detached tmux session.
   *
   * @param {string} name - The session name.
   * @returns {Promise<void>}
   * @throws {Error} When a session with the same name already exists.
   */
  async create(name) {
    if (await this.has(name)) {
      throw new Error(`Session "${name}" already exists`);
    }

    await this.exec(['new-session', '-d', '-s', name]);
  }

  /**
   * Kill (destroy) a tmux session.
   *
   * @param {string} name - The session name to kill.
   * @returns {Promise<void>}
   * @throws {Error} When the session does not exist.
   */
  async kill(name) {
    await this.exec(['kill-session', '-t', name]);
  }

  /**
   * List all active tmux session names.
   *
   * @returns {Promise<string[]>} Array of session name strings.
   */
  async list() {
    try {
      const output = await this.exec(['list-sessions', '-F', '#{session_name}']);
      if (!output) return [];
      return output.split('\n').filter(Boolean);
    } catch {
      // tmux returns error when no server is running
      return [];
    }
  }

  /**
   * Check whether a session with the given name exists.
   *
   * @param {string} name - The session name to check.
   * @returns {Promise<boolean>} True if the session exists.
   */
  async has(name) {
    try {
      await this.exec(['has-session', '-t', name]);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Split the current window into a new pane.
   *
   * @param {string} session - The target session name.
   * @param {object} [opts] - Split options.
   * @param {string} [opts.cwd] - Working directory for the new pane.
   * @param {boolean} [opts.vertical] - Split vertically instead of horizontally.
   * @returns {Promise<string>} The new pane ID (e.g. "%3").
   */
  async split(session, opts = {}) {
    const args = ['split-window', '-d', '-P', '-F', '#{pane_id}', '-t', session];

    if (opts.vertical) args.push('-h');
    if (opts.cwd) args.push('-c', opts.cwd);

    return this.exec(args);
  }

  /**
   * Send keystrokes to a pane.
   *
   * @param {string} target - Pane ID or session:window.pane target.
   * @param {string} text - The text to send.
   * @returns {Promise<void>}
   */
  async send(target, text) {
    await this.exec(['send-keys', '-t', target, text, 'Enter']);
  }

  /**
   * Capture the visible content of a pane.
   *
   * Uses -J to join wrapped lines for clean output.
   *
   * @param {string} target - Pane ID or session:window.pane target.
   * @param {number} [lines=500] - Number of history lines to capture.
   * @returns {Promise<string>} The captured pane content.
   */
  async capture(target, lines = 500) {
    return this.exec([
      'capture-pane', '-p', '-J', '-t', target, '-S', `-${lines}`
    ]);
  }

  /**
   * List panes in a session with metadata.
   *
   * @param {string} session - The session name.
   * @returns {Promise<Array<{id: string, pid: string, active: boolean, title: string}>>}
   */
  async panes(session) {
    const fmt = '#{pane_id}:#{pane_pid}:#{pane_active}:#{pane_title}';
    const output = await this.exec(['list-panes', '-t', session, '-F', fmt]);

    return output.split('\n').filter(Boolean).map(function parsePane(line) {
      const [id, pid, active, title] = line.split(':');
      return { id, pid, active: active === '1', title: title ?? '' };
    });
  }

  /**
   * Check whether a pane's process is still running.
   *
   * Uses list-panes with a filter to reliably detect if the specific
   * pane exists and is not dead. display-message can silently fall back
   * to the active pane when the target no longer exists.
   *
   * @param {string} target - Pane ID.
   * @returns {Promise<boolean>} True if the pane is alive.
   */
  async alive(target) {
    try {
      const output = await this.exec([
        'list-panes', '-a', '-F', '#{pane_id}:#{pane_dead}',
        '-f', `#{==:#{pane_id},${target}}`
      ]);

      if (!output) return false;
      const [, dead] = output.split(':');
      return dead !== '1';
    } catch {
      return false;
    }
  }

  /**
   * Kill a specific pane.
   *
   * @param {string} target - Pane ID to kill.
   * @returns {Promise<void>}
   */
  async killPane(target) {
    await this.exec(['kill-pane', '-t', target]);
  }

  /**
   * Set a pane option.
   *
   * @param {string} target - Pane ID.
   * @param {string} option - The tmux option name (e.g. 'remain-on-exit').
   * @param {string} value - The option value (e.g. 'on').
   * @returns {Promise<void>}
   */
  async set(target, option, value) {
    await this.exec(['set-option', '-p', '-t', target, option, value]);
  }
}
