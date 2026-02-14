import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CliAgent } from '../cli.js';
import { resolve, env, format } from '../models.js';
import { logger } from 'loreli/log';

const log = logger('codex');

/**
 * OpenAI Codex CLI backend. One-shot: runs a command and exits.
 *
 * Each prompt gets a fresh `codex exec` process because Codex CLI
 * exits after completing a single task. The pane is kept alive
 * (remain-on-exit) so output can be captured after the process exits.
 *
 * Flags:
 * - `--full-auto`: auto-approve all tool calls within the sandbox
 * - `--skip-git-repo-check`: run in non-git temp directories
 * - `- < file`: read prompt from stdin (avoids shell injection)
 *
 * @extends CliAgent
 */
export class CodexBackend extends CliAgent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {string} [opts.model='balanced'] - Model alias or exact string.
   * @param {object} [opts.config] - Config instance for model resolution.
   * @param {string} [opts.prompt] - Initial prompt/task to execute.
   * @param {string} [opts.session='loreli'] - Tmux session name.
   */
  constructor(opts) {
    const model = resolve(opts.model ?? 'balanced', 'codex', 'openai', opts.config);

    super({
      ...opts,
      command: buildCommand(model, opts.cwd),
      oneshot: true
    });

    /** @type {string} Resolved model identifier. */
    this.model = model;

    /** @type {object|undefined} Backend-specific environment variables. */
    this._env = env('codex', opts.config);
  }

  /**
   * Spawn the Codex CLI with the initial command.
   *
   * Uses a launcher script via `tmux new-window` (or as the initial
   * session window) to bypass shell initialization (.zshrc).
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const script = await this._script(`exec ${this.command}`, format(this._env));
    this.paneId = await this._launch(script);

    if (this.oneshot) {
      await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    }

    log.info(`spawning ${this.identity?.name ?? '?'} in pane ${this.paneId}: ${this.command}`);
    this.transition('spawned');
  }

  /**
   * Send a prompt to the Codex agent.
   *
   * One-shot backends can't receive messages via tmux send-keys after
   * the initial command exits. Each send():
   *  1. Writes the prompt to a file in the cwd
   *  2. Kills the old pane (previous codex already exited)
   *  3. Spawns a fresh pane with a launcher script
   *  4. Pipes the prompt file via stdin (avoids shell injection)
   *
   * Using `- < file` instead of `"$(cat file)"` prevents expansion
   * of special characters like `$(whoami)` in the prompt text.
   *
   * @param {string} message - The prompt text.
   * @returns {Promise<void>}
   */
  async send(message) {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');

    const file = join(this.cwd, `.loreli-prompt-${Date.now()}.md`);
    await writeFile(file, message, 'utf8');

    try { await this.tmux.killPane(this.paneId); } catch { /* may already be dead */ }

    // Stdin piping: `codex exec ... - < file` reads prompt from stdin.
    // Safe from shell injection — file content is never interpolated.
    const cmd = `${this.command} - < '${file}'`;
    const exports = format(this._env);
    const script = join(this.cwd, `.loreli-run-${Date.now()}.sh`);
    await writeFile(script, `#!/bin/sh\ncd '${this.cwd}'\n${exports}${cmd}\n`, { mode: 0o755 });
    log.info(`${this.identity?.name ?? '?'} re-sending via file: ${script}`);

    this.paneId = await this.tmux.window(this.session, {
      cwd: this.cwd,
      command: script
    });
    await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
  }
}

/**
 * Build the codex CLI command string.
 *
 * Flags:
 * - `--full-auto`: auto-approve all tool usage in sandbox
 * - `--skip-git-repo-check`: agent temp dirs may not be git repos
 * - `-C ${cwd}`: set the working directory for codex
 *
 * @param {string} model - Resolved model identifier.
 * @param {string} cwd - Working directory.
 * @returns {string} CLI command string.
 */
function buildCommand(model, cwd) {
  return `codex exec --model ${model} --full-auto --skip-git-repo-check -C '${cwd}'`;
}
