import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { allTools } from './tools/index.js';
import { Identity, Registry, side, infer } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Orchestrator } from 'loreli/orchestrator';
import { PlannerWorkflow } from 'loreli/planner';
import { ActionWorkflow } from 'loreli/action';
import { ReviewWorkflow } from 'loreli/review';
import { logger } from 'loreli/log';

const log = logger('mcp');

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Empty JSON Schema used when a tool defines no input parameters.
 *
 * @type {object}
 */
const EMPTY_SCHEMA = { type: 'object', properties: {} };

/**
 * Loreli MCP server for agentic team orchestration.
 *
 * Uses the low-level MCP SDK Server instead of McpServer because our
 * tool definitions use plain JSON Schema, not Zod. The low-level API
 * gives us full control over schema serialization and argument passing.
 *
 * Follows the uprising bootstrap pattern: constructor creates the
 * Server, _prepare() registers tools/resources/prompts, start()
 * connects a transport.
 *
 * @example
 * ```js
 * const loreli = new Loreli();
 * await loreli.start();
 * ```
 */
export class Loreli {
  /**
   * @param {object} [configuration] - Server configuration.
   */
  constructor(configuration = {}) {
    /** @type {object} Server configuration. */
    this.config = configuration;

    const instructions = this.loadInstructions();

    /** @type {Server} The low-level MCP server instance. */
    this.server = new Server(
      { name: 'loreli', version: '0.0.0' },
      {
        capabilities: { tools: {}, prompts: {}, resources: {} },
        ...(instructions ? { instructions } : {})
      }
    );

    /** @type {object} Shared runtime context injected into every tool handler. */
    this.ctx = null;

    /** @type {Record<string, object>} Registered tool definitions. */
    this._tools = {};

    /** @type {Promise<void>} Prepared promise. */
    this.prepared = this._prepare();
  }

  /**
   * Load instructions from the instructions.md file.
   *
   * @returns {string|null} Instructions text, or null if file not found.
   */
  loadInstructions() {
    try {
      return readFileSync(join(__dirname, '..', 'instructions.md'), 'utf8');
    } catch {
      return null;
    }
  }

  /**
   * Dynamically update a tool's description and schema after runtime
   * discovery (e.g. available backends, models). Emits a
   * `tools/list_changed` notification so MCP clients refresh.
   *
   * @param {string} name - Tool name to update.
   * @param {object} updates - Properties to merge (description, schema).
   */
  updateTool(name, updates) {
    const tool = this._tools[name];
    if (!tool) return;

    if (updates.description) tool.description = updates.description;
    if (updates.schema) tool.schema = updates.schema;

    // Notify MCP clients that the tool list has changed
    this.server.sendToolListChanged?.();
    log.debug(`tool updated: ${name}`);
  }

  /**
   * Register tool definitions and set up the tools/list and tools/call
   * request handlers on the low-level Server.
   *
   * Each tool handler receives the shared ctx merged with the SDK extra,
   * so tools get real Storage, Registry, BackendRegistry instances.
   *
   * @param {Record<string, object>} tools - Map of tool name to definition.
   */
  tools(tools) {
    this._tools = { ...this._tools, ...tools };
    const registered = this._tools;
    const ctx = this.ctx;

    this.server.setRequestHandler(
      ListToolsRequestSchema,
      async function list() {
        return {
          tools: Object.entries(registered).map(function serialize([name, tool]) {
            return {
              name,
              description: tool.description,
              inputSchema: tool.schema ?? EMPTY_SCHEMA
            };
          })
        };
      }
    );

    this.server.setRequestHandler(
      CallToolRequestSchema,
      async function call(request, extra) {
        const name = request.params.name;
        const tool = registered[name];

        if (!tool) {
          return {
            content: [{ type: 'text', text: `Unknown tool: ${name}` }],
            isError: true
          };
        }

        try {
          // Pass ctx directly so tools can mutate shared state (e.g.
          // bootstrap attaching ctx.hub and ctx.config). SDK extra is
          // available as ctx._extra for tools that need protocol context.
          ctx._extra = extra;
          log.debug(`tool call: ${name}`, { args: request.params.arguments });
          const result = await tool.exec(request.params.arguments ?? {}, ctx);
          log.debug(`tool done: ${name}`);
          return result;
        } catch (err) {
          log.error(`tool error: ${name} — ${err.message}`);
          return {
            content: [{ type: 'text', text: err.message }],
            isError: true
          };
        }
      }
    );
  }

  /**
   * Register prompt definitions on the server.
   *
   * @param {Record<string, object>} prompts - Map of prompt name to definition.
   */
  prompts(prompts) {
    const registered = prompts;

    this.server.setRequestHandler(
      ListPromptsRequestSchema,
      async function list() {
        return {
          prompts: Object.entries(registered).map(function serialize([name, prompt]) {
            return { name, description: prompt.description };
          })
        };
      }
    );

    this.server.setRequestHandler(
      GetPromptRequestSchema,
      async function get(request) {
        const prompt = registered[request.params.name];
        if (!prompt) throw new Error(`Unknown prompt: ${request.params.name}`);
        return prompt.exec(request.params.arguments ?? {});
      }
    );
  }

  /**
   * Register resource definitions on the server.
   *
   * @param {Record<string, object>} resources - Map of resource URI to definition.
   */
  resources(resources) {
    const registered = resources;

    this.server.setRequestHandler(
      ListResourcesRequestSchema,
      async function list() {
        return {
          resources: Object.entries(registered).map(function serialize([uri, resource]) {
            return { uri, name: resource.name };
          })
        };
      }
    );

    this.server.setRequestHandler(
      ReadResourceRequestSchema,
      async function read(request) {
        const resource = registered[request.params.uri];
        if (!resource) throw new Error(`Unknown resource: ${request.params.uri}`);
        return resource.exec();
      }
    );
  }

  /**
   * Async initialization: create real dependencies, build the shared
   * context, then register all tools.
   *
   * The ctx object is a live reference — tools that mutate it (e.g.
   * bootstrap attaches ctx.hub and ctx.config at runtime) affect all
   * subsequent tool calls.
   *
   * @returns {Promise<void>}
   */
  async _prepare() {
    const home = this.config.home ?? process.env.LORELI_HOME ?? join(homedir(), '.loreli');
    const identityRegistry = new Registry();
    const backendRegistry = new BackendRegistry();
    const storage = new Storage({ home });

    const orchestrator = new Orchestrator({ hub: null, identityRegistry, backendRegistry, storage });

    this.ctx = {
      hub: null,
      storage,
      identityRegistry,
      backendRegistry,
      orchestrator,
      planner: new PlannerWorkflow(orchestrator, null),
      action: new ActionWorkflow(orchestrator, null),
      review: new ReviewWorkflow(orchestrator, null),
      samplingAvailable: false,
      clientIdentity: null,
      clientName: null,
      clientVersion: null,
      config: null,
      repo: null,
      boardId: null,
      sessionId: null,
      server: this
    };

    const tools = allTools();
    this.tools(tools);
    this._hookInitialized();
  }

  /**
   * Hook into the SDK's `oninitialized` callback to extract client identity
   * from the standard MCP handshake. The SDK's `Server._oninitialize()`
   * already handles the initialize request, stores `clientInfo` via
   * `this._clientVersion`, and negotiates protocol version. We must NOT
   * override that handler — doing so would break capability negotiation.
   *
   * Instead, we use `server.oninitialized` (fired after the SDK completes
   * its own initialization) and read back the stored values via
   * `getClientVersion()` and `getClientCapabilities()`.
   */
  _hookInitialized() {
    const ctx = this.ctx;
    const server = this.server;

    server.oninitialized = function onInitialized() {
      const client = server.getClientVersion?.() ?? { name: 'unknown', version: 'unknown' };
      const caps = server.getClientCapabilities?.() ?? {};
      const name = client.name ?? 'unknown';
      const ver = client.version ?? 'unknown';

      log.info(`MCP client connected: ${name} v${ver}`);

      ctx.samplingAvailable = Boolean(caps.sampling);
      ctx.clientName = name;
      ctx.clientVersion = ver;

      // Build a lightweight identity from the connecting client info
      const provider = infer(name);
      const theme = ctx.config?.get?.('theme') ?? 'transformers';

      ctx.clientIdentity = new Identity({
        name: name.toLowerCase().replace(/\s+/g, '-'),
        instance: 0,
        provider,
        model: name,
        theme,
        faction: side(provider) === 'yin' ? 'yin' : 'yang'
      });

      log.info(`client identity set: ${ctx.clientIdentity.name} (${provider})`);
    };
  }

  /**
   * Start the server with a given transport.
   * Registers SIGINT/SIGTERM handlers to persist session state on exit
   * without killing tmux panes, so agents survive orchestrator shutdown.
   *
   * @param {object} [transport] - MCP transport (defaults to stdio).
   * @returns {Promise<Server>} The connected server.
   */
  async start(transport) {
    await this.prepared;

    if (!transport) {
      const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
      transport = new StdioServerTransport();
    }

    // Signal handlers: persist state, do NOT kill tmux panes
    const self = this;
    async function gracefulExit() {
      self.ctx?.orchestrator?.unwatch?.();
      self.ctx?.orchestrator?.stopMonitor?.();

      if (self.ctx?.sessionId && self.ctx?.storage) {
        for (const [name, agent] of self.ctx.orchestrator?.agents ?? []) {
          try {
            await self.ctx.storage.save(self.ctx.sessionId, name, {
              identity: agent.identity?.toJSON?.() ?? agent.identity,
              role: agent.role,
              state: agent.state,
              paneId: agent.paneId ?? null,
              lastActivity: new Date().toISOString()
            });
          } catch { /* best-effort persistence */ }
        }
      }

      process.exit(0);
    }

    process.on('SIGINT', gracefulExit);
    process.on('SIGTERM', gracefulExit);

    log.info('loreli MCP server starting');
    await this.server.connect(transport);
    log.info('loreli MCP server connected');

    return this.server;
  }
}
