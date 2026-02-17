import { Agent } from '../base.js';

/**
 * MCP Sampling API backend. Zero-dependency fallback.
 *
 * When no CLI backends are found, uses the connected MCP client's
 * sampling/createMessage API to delegate work. The connected IDE agent
 * IS the agent — no separate process is spawned.
 *
 * @extends Agent
 */
export class SamplingBackend extends Agent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {object} opts.server - MCP server instance (for createMessage).
   */
  constructor(opts) {
    super(opts);

    /** @type {object} MCP server instance. */
    this.server = opts.server;

    /** @type {string|null} Last response from sampling. */
    this.lastResponse = null;
  }

  /**
   * "Spawn" the sampling backend.
   *
   * No process to start — the connected client IS the agent.
   * Requests identification via sampling to discover provider/model.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    this.transition('spawned');
  }

  /**
   * Send a message to the connected client via MCP sampling.
   *
   * @param {string} message - The work instructions.
   * @returns {Promise<string>} The client's response text.
   */
  async send(message) {
    if (!this.server?.createMessage) {
      throw new Error('MCP server does not support sampling/createMessage');
    }
    if (this.canTransition('working')) this.transition('working');

    const response = await this.server.createMessage({
      messages: [{ role: 'user', content: { type: 'text', text: message } }],
      maxTokens: 16000
    });

    this.lastResponse = response?.content?.text ?? JSON.stringify(response);
    return this.lastResponse;
  }

  /**
   * Capture the last response from sampling.
   *
   * @returns {Promise<string>}
   */
  async capture() {
    return this.lastResponse ?? '';
  }

  /**
   * The sampling backend is alive as long as the MCP transport is connected.
   * The SDK sets server.transport to undefined when the connection closes.
   *
   * @returns {Promise<boolean>}
   */
  async alive() {
    return Boolean(this.server?.transport);
  }

  /**
   * No process to stop for sampling backends.
   *
   * @returns {Promise<void>}
   */
  async stop() {
    if (this.state !== 'dormant') this.transition('dormant');
  }
}
