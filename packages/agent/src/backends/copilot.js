import { CliAgent } from '../cli.js';

/**
 * GitHub Copilot CLI backend. Placeholder.
 *
 * Will be implemented when copilot-cli support is available.
 *
 * @extends CliAgent
 */
export class CopilotBackend extends CliAgent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   */
  constructor(opts) {
    super({ ...opts, command: 'copilot-cli', oneshot: false });
  }
}
