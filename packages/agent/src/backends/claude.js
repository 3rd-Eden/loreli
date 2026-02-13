import { CliAgent } from '../cli.js';
import { resolve } from '../models.js';

/**
 * Claude Code CLI backend. Interactive: stays running in a tmux pane.
 *
 * Spawns `claude` with agent team flags. The agent remains alive across
 * the full claim-work-review-merge cycle, receiving messages via tmux send-keys.
 *
 * @extends CliAgent
 */
export class ClaudeBackend extends CliAgent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {string} [opts.model='balanced'] - Model alias or exact string.
   * @param {string} [opts.prompt] - Initial prompt/instructions.
   */
  constructor(opts) {
    const model = resolve(opts.model ?? 'balanced', 'anthropic');

    super({
      ...opts,
      command: buildCommand(opts.identity, model, opts.prompt),
      oneshot: false
    });

    /** @type {string} Resolved model identifier. */
    this.model = model;
  }
}

/**
 * Build the claude CLI command string.
 *
 * @param {object} identity - Agent identity.
 * @param {string} model - Resolved model identifier.
 * @param {string} [prompt] - Initial prompt.
 * @returns {string} CLI command string.
 */
function buildCommand(identity, model, prompt) {
  const parts = [
    'claude',
    `--model ${model}`
  ];

  if (prompt) parts.push(`--prompt "${prompt.replace(/"/g, '\\"')}"`);

  return parts.join(' ');
}
