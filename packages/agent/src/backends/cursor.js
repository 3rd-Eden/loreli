import { CliAgent } from '../cli.js';
import { resolve } from '../models.js';

/**
 * Cursor Agent CLI backend. Interactive: stays running in a tmux pane.
 *
 * Spawns `cursor-agent` with `--workspace` and `--model` flags. The agent
 * remains alive across the full claim-work-review-merge cycle, receiving
 * messages via tmux send-keys.
 *
 * Cursor Agent is multi-provider — it can run models from Anthropic, OpenAI,
 * Google, and others. The `--model` flag accepts model names like
 * `opus-4.6-thinking`, `sonnet-4.5`, `gpt-5.2`, `gemini-3-pro`, etc.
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
   * @param {string} [opts.prompt] - Initial prompt/instructions.
   */
  constructor(opts) {
    const model = resolve(opts.model ?? 'balanced', opts.identity?.provider ?? 'anthropic');

    super({
      ...opts,
      command: buildCommand(model, opts.cwd, opts.prompt),
      oneshot: false
    });

    /** @type {string} Resolved model identifier. */
    this.model = model;
  }
}

/**
 * Map loreli model identifiers to cursor-agent model names.
 * Cursor uses its own short names for models.
 *
 * @type {Record<string, string>}
 */
const CURSOR_MODELS = {
  'claude-sonnet-4-20250514': 'sonnet-4.5',
  'claude-opus-4-20250514': 'opus-4.5',
  'gpt-4o-mini': 'gpt-4o-mini',
  'gpt-4o': 'gpt-4o',
  'o3': 'o3'
};

/**
 * Build the cursor-agent CLI command string.
 *
 * @param {string} model - Resolved model identifier from loreli's model system.
 * @param {string} [cwd] - Working directory for --workspace.
 * @param {string} [prompt] - Initial prompt.
 * @returns {string} CLI command string.
 */
function buildCommand(model, cwd, prompt) {
  const cursorModel = CURSOR_MODELS[model] ?? model;

  const parts = [
    'cursor-agent',
    `--model ${cursorModel}`
  ];

  if (cwd) parts.push(`--workspace ${cwd}`);
  if (prompt) parts.push(`"${prompt.replace(/"/g, '\\"')}"`);

  return parts.join(' ');
}
