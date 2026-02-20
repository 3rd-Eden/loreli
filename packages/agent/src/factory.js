import { prepare, pathFor, mirror, create as createWorktree } from 'loreli/workspace';
import { vendor, pick } from 'loreli/identity';
import { resolve as resolveModel } from './models.js';
import { logger } from 'loreli/log';

const log = logger('factory');

/**
 * Agent factory that centralizes the creation pipeline:
 * discover → acquire identity → create cwd → select backend → instantiate.
 *
 * Both the orchestrator's `enlist()` and `rework()` paths were duplicating
 * this sequence with subtle inconsistencies (e.g. rework used `defaultBackend()`
 * instead of `forProvider()`). This class is the single source of truth.
 *
 * The factory **creates** agents but does not **spawn** them. Spawning
 * and registration is the caller's responsibility (e.g. the orchestrator's
 * `spawn()` method handles process start, map registration, and rollback).
 *
 * The factory composes the backend registry and identity registry — it does
 * not own them. The orchestrator (or any other caller) injects them.
 */
export class Factory {
  /**
   * @param {object} opts
   * @param {import('./backends/index.js').BackendRegistry} opts.backends - Backend registry.
   * @param {import('loreli/identity').Registry} opts.identities - Identity registry.
   * @param {object} [opts.config] - Config instance for model resolution.
   */
  constructor({ backends, identities, config }) {
    /** @type {import('./backends/index.js').BackendRegistry} */
    this.backends = backends;

    /** @type {import('loreli/identity').Registry} */
    this.identities = identities;

    /** @type {object|undefined} */
    this.config = config;
  }

  /**
   * Create an agent for the given provider and role.
   *
   * Pipeline:
   *  1. Discover available backends (idempotent)
   *  2. Acquire a themed identity from the identity registry
   *  3. Create the agent's working directory
   *  4. Select the best backend via `forProvider()`
   *  5. Instantiate the backend class
   *
   * The returned agent is in `idle` state — call `agent.spawn()` (or
   * the orchestrator's `spawn()` for registration+rollback) to start it.
   *
   * When a `server` reference is provided (MCP sampling transport),
   * it overrides backend selection and uses `sampling` directly. This
   * preserves test wiring where agents communicate through SamplingBackend.
   *
   * @param {string} provider - AI provider ('anthropic', 'openai').
   * @param {string} role - Agent role ('action', 'reviewer', 'planner').
   * @param {object} [opts] - Additional options.
   * @param {string} [opts.theme='transformers'] - Theme for identity.
   * @param {string} [opts.model='balanced'] - Model alias or exact string.
   * @param {object} [opts.config] - Config instance override (falls back to factory-level config).
   * @param {object} [opts.server] - MCP server reference for sampling backend.
   * @param {string} [opts.cwd] - Override working directory (default: ~/.loreli/workspaces/loreli-{name}).
   * @returns {Promise<object>} The unspawned agent instance (state: idle).
   */
  async create(provider, role, opts = {}) {
    const theme = opts.theme ?? pick('transformers');
    const model = opts.model ?? 'balanced';

    await this.backends.discover();

    // Resolve backend before identity acquisition — model resolution
    // is backend-specific (each backend has its own model table).
    let backendName;
    if (opts.server) {
      backendName = 'sampling';
    } else {
      backendName = this.backends.forProvider(provider);
    }

    // Resolve the model alias to a concrete identifier so the identity
    // carries the real model name for signatures and labels. Without
    // this, identities created via Factory.create() (the enlist() path)
    // would have an empty model while add_agent identities had the
    // resolved name — causing "unknown" in reviewer stamps.
    const config = opts.config ?? this.config;
    const resolved = resolveModel(model, backendName, vendor(provider), config);

    const identity = this.identities.acquire(theme, provider, resolved, opts.taken);

    // Update context.agent before prepare() and backend construction
    // so the Codex -c flags and .mcp.json env vars have the real name
    // instead of null. Context is mutated in-place intentionally —
    // callers (e.g. enlist) pass the same reference and read it back.
    if (opts.context) {
      opts.context.agent = identity.name;

      // Thread deny list into context so prepare() scaffolds the
      // deny script and hooks files. Config may not be available
      // in all call paths (e.g. tests), so guard with ?.
      if (!opts.context.denied) {
        opts.context.denied = config?.get?.('agents.disallowedTools') ?? [];
      }
    }

    let cwd = opts.cwd ?? pathFor(identity.name);

    // Collect scaffold descriptors from all registered backends so
    // workspace.prepare() and workspace.create() write configs, hooks,
    // and files generically — no backend-specific knowledge needed.
    const descriptors = this.backends.scaffoldAll(opts.context);

    // When we have full orchestration context (repo + home), create a
    // git worktree instead of an empty directory. This gives the agent
    // a fully checked-out repo with zero network overhead per agent —
    // all from a shared bare mirror. Sampling agents skip this since
    // they communicate through the MCP transport, not local files.
    // Tests that pass partial context (no home) fall through to prepare().
    if (opts.context?.repo && opts.context?.home && !opts.cwd && !opts.server) {
      const url = `https://github.com/${opts.context.repo}.git`;
      const bare = await mirror(url, { home: opts.context.home, token: opts.context.token });
      cwd = await createWorktree(bare, 'HEAD', identity.name, undefined, opts.context, descriptors);
      log.info(`worktree ready at ${cwd} from mirror of ${opts.context.repo}`);
    } else {
      await prepare(cwd, opts.context, descriptors);
    }

    const agentOpts = { identity, role, cwd, model, config };
    if (opts.server) agentOpts.server = opts.server;
    if (opts.context) agentOpts.context = opts.context;

    log.info(`created ${identity.name} (${role}) via ${backendName}`);
    return this.backends.create(backendName, agentOpts);
  }
}
