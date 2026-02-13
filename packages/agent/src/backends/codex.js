import { CliAgent } from '../cli.js';
import { resolve } from '../models.js';

/**
 * OpenAI Codex CLI backend. One-shot: runs a command and exits.
 *
 * Spawns `codex exec` with the prompt. The pane is kept alive
 * (remain-on-exit) so output can be captured after the process exits.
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
   * @param {string} opts.prompt - The prompt/task to execute.
   */
  constructor(opts) {
    const model = resolve(opts.model ?? 'balanced', 'openai');

    super({
      ...opts,
      command: `codex exec --model ${model} --full-auto -C ${opts.cwd} "${(opts.prompt ?? '').replace(/"/g, '\\"')}"`,
      oneshot: true
    });

    /** @type {string} Resolved model identifier. */
    this.model = model;
  }
}
