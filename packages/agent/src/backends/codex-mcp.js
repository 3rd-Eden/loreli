import { Agent } from '../base.js';
import { logger } from 'loreli/log';

const log = logger('codex-mcp');

/**
 * Codex MCP backend. Spawns Codex as an MCP server and communicates
 * via MCP protocol using StdioClientTransport.
 *
 * Uses `codex --mcpserver` which starts Codex as an MCP server
 * that can receive tasks via MCP tool calls. The SDK's
 * StdioClientTransport handles process lifecycle — we do not
 * spawn the child process manually to avoid double-spawn.
 *
 * @extends Agent
 */
export class CodexMcpBackend extends Agent {
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   */
  constructor(opts) {
    super(opts);

    /** @type {object|null} MCP Client instance connected to the spawned Codex server. */
    this.client = null;

    /** @type {object|null} MCP transport to the Codex process. */
    this.transport = null;

    /** @type {string} Last response captured from Codex. */
    this.lastResponse = '';
  }

  /**
   * Spawn Codex as an MCP server via StdioClientTransport.
   * The transport manages the child process — no manual cpSpawn needed.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');

    this.transport = new StdioClientTransport({
      command: 'codex',
      args: ['--mcpserver'],
      cwd: this.cwd
    });

    this.client = new Client({ name: 'loreli-codex-bridge', version: '0.0.0' });
    await this.client.connect(this.transport);

    log.info(`${this.identity?.name ?? '?'} connected to codex mcp server`);
    this.transition('spawned');
  }

  /**
   * Send a task to Codex via MCP tool call.
   *
   * @param {string} message - The prompt/task.
   * @returns {Promise<string>} Codex's response.
   */
  async send(message) {
    if (!this.client) throw new Error('Codex MCP session not established — call spawn() first');
    if (this.canTransition('working')) this.transition('working');

    const result = await this.client.callTool({
      name: 'exec',
      arguments: { prompt: message, cwd: this.cwd }
    });

    this.lastResponse = result?.content?.[0]?.text ?? JSON.stringify(result);
    return this.lastResponse;
  }

  /**
   * Capture the last response from the Codex MCP session.
   *
   * @returns {Promise<string>}
   */
  async capture() {
    return this.lastResponse;
  }

  /**
   * Check if the Codex MCP process is still alive.
   *
   * @returns {Promise<boolean>}
   */
  async alive() {
    if (!this.transport) return false;
    // StdioClientTransport exposes the underlying child process
    const proc = this.transport._process ?? this.transport.process;
    if (!proc) return this.client !== null;
    return !proc.killed && proc.exitCode === null;
  }

  /**
   * Close the MCP client and kill the Codex process.
   *
   * @returns {Promise<void>}
   */
  async stop() {
    if (this.client) {
      try { await this.client.close(); } catch { /* may already be closed */ }
      this.client = null;
    }

    if (this.transport) {
      try { await this.transport.close(); } catch { /* may already be closed */ }
      this.transport = null;
    }

    if (this.state !== 'dormant') this.transition('dormant');
  }
}
