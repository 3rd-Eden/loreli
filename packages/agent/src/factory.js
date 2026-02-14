import { prepare } from 'loreli/workspace';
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
   * @param {string} [opts.cwd] - Override working directory (default: /tmp/loreli-{name}).
   * @returns {Promise<object>} The unspawned agent instance (state: idle).
   */
  async create(provider, role, opts = {}) {
    const theme = opts.theme ?? 'transformers';
    const model = opts.model ?? 'balanced';

    await this.backends.discover();

    const identity = this.identities.acquire(theme, provider);
    const cwd = opts.cwd ?? `/tmp/loreli-${identity.name}`;
    await prepare(cwd);

    // Sampling override: when a server reference exists, use the sampling
    // backend so the agent communicates through the MCP transport.
    let backendName;
    if (opts.server) {
      backendName = 'sampling';
    } else {
      backendName = this.backends.forProvider(provider);
    }

    const config = opts.config ?? this.config;
    const agentOpts = { identity, role, cwd, model, config };
    if (opts.server) agentOpts.server = opts.server;

    log.info(`created ${identity.name} (${role}) via ${backendName}`);
    return this.backends.create(backendName, agentOpts);
  }
}
