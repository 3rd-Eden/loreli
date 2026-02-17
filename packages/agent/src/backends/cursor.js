import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CliAgent } from '../cli.js';
import { resolve, env } from '../models.js';
import { logger } from 'loreli/log';

const log = logger('cursor');

/**
 * Interval for polling pane content during startup.
 * @type {number}
 */
const READY_POLL = 1000;

/**
 * Maximum time to wait for cursor-agent to become ready.
 * @type {number}
 */
const READY_TIMEOUT = 60000;

/**
 * Cursor Agent CLI backend. Interactive: stays running in a tmux pane.
 *
 * Cursor Agent is the multi-provider workhorse — it can run models from
 * Anthropic, OpenAI, Google, and others through a single CLI. This makes
 * it the natural fallback when provider-specific CLIs (claude, codex) are
 * unavailable or their API endpoints are unreachable.
 *
 * The yin/yang adversarial pairing is preserved because each agent's
 * identity carries its provider. The model resolver maps `balanced` to
 * `claude-sonnet-4-20250514` for anthropic and `gpt-4o` for openai.
 * The CURSOR_MODELS table then translates those API identifiers into
 * cursor-agent short names.
 *
 * Flags:
 * - `--force`: auto-approve tool usage (file writes, bash commands)
 * - `--sandbox disabled`: no sandbox isolation prompts
 * - `--approve-mcps`: auto-approve scaffolded Loreli MCP server
 *
 * @extends CliAgent
 */
export class CursorBackend extends CliAgent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {string} [opts.model='balanced'] - Model alias or exact string.
   * @param {object} [opts.config] - Config instance for model resolution.
   * @param {string} [opts.session='loreli'] - Tmux session name.
   * @param {number} [opts.readyTimeout=60000] - Max ms to wait for CLI readiness.
   */
  constructor(opts) {
    const provider = opts.identity?.provider ?? 'anthropic';
    const model = resolve(opts.model ?? 'balanced', 'cursor', provider, opts.config);

    super({
      ...opts,
      command: buildCommand(model, opts.cwd),
      oneshot: false
    });

    /** @type {string} Resolved model identifier. */
    this.model = model;

    /** @type {object|undefined} Backend-specific environment variables. */
    this._env = env('cursor', opts.config);

    /** @type {number} Max ms to wait for CLI readiness. */
    this.readyTimeout = opts.readyTimeout ?? READY_TIMEOUT;
  }

  /**
   * Spawn cursor-agent and wait for readiness.
   *
   * Builds an inline shell command with env exports and passes it
   * directly to tmux — no launcher scripts on disk.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const cmd = this._shell(`exec ${this.command}`, this._env);
    this.paneId = await this._launch(cmd);

    log.info(`spawning ${this.identity?.name ?? '?'} in pane ${this.paneId}: ${this.command}`);
    this.transition('spawned');

    await this._navigate();
  }

  /**
   * Wait for cursor-agent to finish initializing.
   *
   * Polls the pane output for the model name banner. cursor-agent
   * prints the selected model and a prompt marker when ready.
   * The `">"` check alone is too weak (could match early output),
   * so we also require the output exceeds a minimum length and
   * contains a model-related keyword.
   *
   * @returns {Promise<void>}
   */
  async _navigate() {
    if (this.readyTimeout <= 0) return;

    const deadline = Date.now() + this.readyTimeout;
    const name = this.identity?.name ?? '?';

    while (Date.now() < deadline) {
      const output = await this.tmux.capture(this.paneId);

      // cursor-agent prints its model selection and prompt when ready.
      // Require meaningful output length and either "> " prompt or
      // "model" keyword to avoid false positives from early output.
      if (output.length > 50 && (output.includes('> ') || output.includes('model'))) {
        log.info(`${name} ready — cursor-agent prompt detected`);
        return;
      }

      await new Promise(function wait(r) { setTimeout(r, READY_POLL); });
    }

    log.warn(`${name} readiness timeout after ${this.readyTimeout}ms — proceeding anyway`);
  }

  /**
   * Send a prompt to cursor-agent's interactive session.
   *
   * Multi-line prompts are written to a Markdown file and a single-line
   * reference is sent, matching the ClaudeBackend pattern. This avoids
   * tmux send-keys fragmenting the message at newlines.
   *
   * @param {string} message - The prompt text.
   * @returns {Promise<void>}
   */
  async send(message) {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');
    if (this.canTransition('working')) this.transition('working');

    if (!message.includes('\n')) {
      await this.tmux.send(this.paneId, message);
      return;
    }

    const file = join(this.cwd, `.loreli-task-${Date.now()}.md`);
    await writeFile(file, message, 'utf8');
    log.info(`${this.identity?.name ?? '?'} prompt written to ${file}`);

    await this.tmux.send(this.paneId,
      `Read the complete task instructions from ${file} and execute them. Follow every instruction precisely.`
    );
  }
}

/**
 * Build the cursor-agent CLI command string.
 *
 * Model names are resolved directly from config — no translation table.
 * The `backends.cursor.models` config maps tiers to cursor-agent native
 * names per provider (e.g. `sonnet-4.5-thinking`, `gpt-5.3-codex`).
 *
 * Flags:
 * - `--model`: resolved cursor-agent model name
 * - `--force`: auto-approve all tool usage
 * - `--sandbox disabled`: disable sandbox isolation prompts
 * - `--approve-mcps`: auto-approve the scaffolded Loreli MCP server
 * - `--workspace`: set the working directory
 *
 * @param {string} model - Resolved cursor-agent model name from config.
 * @param {string} [cwd] - Working directory for --workspace.
 * @returns {string} CLI command string.
 */
function buildCommand(model, cwd) {
  const parts = [
    'cursor-agent',
    `--model ${model}`,
    '--force',
    '--sandbox disabled',
    '--approve-mcps'
  ];

  if (cwd) parts.push(`--workspace '${cwd}'`);

  return parts.join(' ');
}
