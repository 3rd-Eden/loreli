import { execFileSync } from 'node:child_process';

/**
 * Map of built-in backends with their module paths and metadata.
 * Mirrors the reference registry.py _BUILTIN_BACKENDS pattern.
 *
 * @type {Record<string, {path: string, cls: string, binary: string, provider: string, type: string}>}
 */
const BUILTIN_BACKENDS = {
  claude: { path: './claude.js', cls: 'ClaudeBackend', binary: 'claude', provider: 'anthropic', type: 'interactive' },
  codex: { path: './codex.js', cls: 'CodexBackend', binary: 'codex', provider: 'openai', type: 'one-shot' },
  'codex-mcp': { path: './codex-mcp.js', cls: 'CodexMcpBackend', binary: 'codex', provider: 'openai', type: 'interactive' },
  cursor: { path: './cursor.js', cls: 'CursorBackend', binary: 'cursor-agent', provider: 'multi', type: 'interactive' },
  copilot: { path: './copilot.js', cls: 'CopilotBackend', binary: 'copilot-cli', provider: 'unknown', type: 'interactive' }
};

/**
 * Discovers and manages available agent backends.
 *
 * Checks for CLI binaries on PATH and lazy-loads backend classes at
 * discovery time. Supports dynamic registration for future SDK backends.
 * Always registers SamplingBackend as a zero-dependency fallback.
 */
export class BackendRegistry {
  constructor() {
    /** @type {Map<string, {cls: Function|null, provider: string, type: string, binary?: string}>} */
    this.backends = new Map();

    /** @type {Map<string, {name: string, provider: string, binary: string, type: string}>} */
    this.discovered = new Map();

    /**
     * Failure counts per backend. Used to detect degraded backends
     * that repeatedly fail (e.g. budget exhaustion, rate limits).
     *
     * @type {Map<string, {count: number, first: number, last: number}>}
     */
    this._failures = new Map();
  }

  /**
   * Register a backend class.
   *
   * @param {string} name - Backend name (e.g. 'claude', 'codex').
   * @param {Function} cls - Backend class constructor.
   * @param {object} meta - Backend metadata.
   * @param {string} meta.provider - AI provider ('anthropic', 'openai').
   * @param {string} meta.type - 'interactive' or 'one-shot'.
   * @param {string} [meta.binary] - CLI binary name to check on PATH.
   */
  register(name, cls, meta) {
    this.backends.set(name, { cls, ...meta });
  }

  /**
   * Discover available backends by checking for CLI binaries on PATH.
   * Lazy-loads the actual backend class for each discovered binary so
   * that create() can instantiate real agent instances.
   *
   * Always registers SamplingBackend as a fallback (no binary needed).
   *
   * @returns {Promise<void>}
   */
  async discover() {
    this.discovered.clear();

    for (const [name, meta] of Object.entries(BUILTIN_BACKENDS)) {
      if (which(meta.binary)) {
        const mod = await import(meta.path);
        const cls = mod[meta.cls];

        this.discovered.set(name, { name, provider: meta.provider, binary: meta.binary, type: meta.type });
        this.backends.set(name, { cls, provider: meta.provider, type: meta.type, binary: meta.binary });
      }
    }

    // SamplingBackend is always available — no binary required
    if (!this.backends.has('sampling')) {
      const { SamplingBackend } = await import('./sampling.js');
      this.backends.set('sampling', { cls: SamplingBackend, provider: 'mcp', type: 'interactive' });
    }
  }

  /**
   * List all discovered (available) backends.
   *
   * @returns {Array<{name: string, provider: string, binary: string, type: string}>}
   */
  available() {
    return [...this.discovered.values()];
  }

  /**
   * List unique providers from discovered backends.
   *
   * When cursor-agent is discovered (provider `multi`), it is expanded
   * into `cursor-openai` and `cursor-anthropic` virtual providers.
   * This makes every provider in the returned list directly usable for
   * identity acquisition and yin/yang pairing.
   *
   * @returns {string[]} Array of provider names.
   */
  providers() {
    const providerSet = new Set();
    for (const info of this.discovered.values()) {
      if (info.provider === 'multi') {
        providerSet.add('cursor-openai');
        providerSet.add('cursor-anthropic');
      } else if (info.provider !== 'unknown') {
        providerSet.add(info.provider);
      }
    }
    return [...providerSet];
  }

  /**
   * Check if a specific backend is available.
   *
   * @param {string} name - Backend name.
   * @returns {boolean}
   */
  has(name) {
    return this.backends.has(name);
  }

  /**
   * Get a backend entry by name.
   *
   * @param {string} name - Backend name.
   * @returns {{cls: Function|null, provider: string, type: string, binary?: string}|undefined}
   */
  get(name) {
    return this.backends.get(name);
  }

  /**
   * Record a backend failure. Repeated failures within a time window
   * mark the backend as degraded, triggering fallback to cursor-agent.
   *
   * @param {string} name - Backend name (e.g. 'codex', 'claude').
   */
  recordFailure(name) {
    const entry = this._failures.get(name) ?? { count: 0, first: 0, last: 0 };
    entry.count++;
    if (!entry.first) entry.first = Date.now();
    entry.last = Date.now();
    this._failures.set(name, entry);
  }

  /**
   * Check if a backend is degraded. A backend is degraded when it has
   * 2+ failures within the last 30 minutes — indicating a systemic
   * issue like budget exhaustion or API outage.
   *
   * @param {string} name - Backend name.
   * @returns {boolean} True if the backend is degraded.
   */
  degraded(name) {
    const entry = this._failures.get(name);
    if (!entry) return false;
    const window = 30 * 60 * 1000;
    return entry.count >= 2 && (Date.now() - entry.last) < window;
  }

  /**
   * Clear failure history for a backend. Called when a backend
   * successfully completes work, proving it has recovered.
   *
   * @param {string} name - Backend name.
   */
  clearFailures(name) {
    this._failures.delete(name);
  }

  /**
   * Select the best backend for a given AI provider.
   *
   * Resolution order:
   *  1. Virtual cursor providers (`cursor-openai`, `cursor-anthropic`)
   *     route directly to the cursor backend
   *  2. Exact provider match (claude for anthropic, codex for openai)
   *     — skipped when the matched backend is degraded and a multi-
   *     provider fallback exists
   *  3. Multi-provider backend (cursor-agent — runs any provider)
   *  4. Generic default fallback via {@link defaultBackend}
   *
   * This is the primary entry point for provider-aware backend selection.
   * The orchestrator and any other consumer should call this instead of
   * implementing their own discovery logic.
   *
   * @param {string} provider - AI provider ('anthropic', 'openai', 'cursor-openai', 'cursor-anthropic').
   * @returns {string} Backend name.
   * @throws {Error} When no suitable backend is available.
   */
  forProvider(provider) {
    // 1. Virtual cursor providers route to cursor backend directly
    if (provider?.startsWith('cursor-')) {
      for (const info of this.discovered.values()) {
        if (info.provider === 'multi') return info.name;
      }
    }

    // 2. Exact provider match among discovered CLI backends
    for (const info of this.discovered.values()) {
      if (info.provider === provider) {
        if (this.degraded(info.name)) {
          const cursor = this._cursorFallback();
          if (cursor) return cursor;
        }
        return info.name;
      }
    }

    // 3. Multi-provider backend (cursor-agent runs both sides)
    for (const info of this.discovered.values()) {
      if (info.provider === 'multi') return info.name;
    }

    // 4. Fall through to default
    return this.defaultBackend();
  }

  /**
   * Find the cursor (multi-provider) backend among discovered backends.
   *
   * @returns {string|null} Backend name, or null if not available.
   */
  _cursorFallback() {
    for (const info of this.discovered.values()) {
      if (info.provider === 'multi') return info.name;
    }
    return null;
  }

  /**
   * Return the default backend name using priority:
   *  1. claude (provider-specific, interactive)
   *  2. cursor (multi-provider, interactive)
   *  3. first discovered backend
   *  4. sampling (always available, no binary needed)
   *
   * @returns {string} Backend name.
   * @throws {Error} When no backends are available.
   */
  defaultBackend() {
    if (this.discovered.has('claude')) return 'claude';
    if (this.discovered.has('cursor')) return 'cursor';

    const first = this.discovered.keys().next();
    if (!first.done) return first.value;

    if (this.backends.has('sampling')) return 'sampling';

    throw new Error('No backends available — install claude, cursor-agent, or codex CLI');
  }

  /**
   * Resolve the best backend for a provider with optional explicit override.
   *
   * Resolution order:
   *  1. Explicit override: if provided and registered, use it directly
   *  2. Provider-native match via {@link forProvider}
   *
   * This is the canonical entry point for all backend selection. It
   * consolidates the duplicate resolution logic that previously existed
   * in both BackendRegistry and the MCP tools layer.
   *
   * @param {string} provider - AI provider ('anthropic', 'openai', 'cursor-openai', 'cursor-anthropic').
   * @param {string} [explicit] - Explicitly requested backend name.
   * @returns {string} Backend name.
   * @throws {Error} When no suitable backend is available.
   */
  resolve(provider, explicit) {
    if (explicit && this.has(explicit)) return explicit;
    return this.forProvider(provider);
  }

  /**
   * Check whether a backend is interactive (long-lived) or one-shot.
   *
   * @param {string} name - Backend name.
   * @returns {boolean} True if the backend is interactive.
   */
  isInteractive(name) {
    const info = this.backends.get(name);
    return info?.type === 'interactive';
  }

  /**
   * Select an interactive backend for a given provider when available.
   *
   * Used by the scaling handler to avoid one-shot backends for roles
   * that benefit from long-lived sessions (e.g. reviewers processing
   * multiple PRs without the spawn/exit/re-dispatch cycle).
   *
   * Resolution order:
   *  1. Discovered interactive backend matching the exact provider
   *  2. Discovered multi-provider interactive backend (cursor)
   *  3. Fallback to standard provider resolution (may be one-shot)
   *
   * @param {string} provider - AI provider ('anthropic', 'openai', etc.).
   * @returns {string} Backend name — interactive if available.
   */
  preferInteractive(provider) {
    // Exact provider match among interactive discovered backends
    for (const [name, info] of this.discovered) {
      if (info.type === 'interactive' && info.provider === provider) return name;
    }

    // Multi-provider interactive backend (cursor serves any provider)
    for (const [name, info] of this.discovered) {
      if (info.type === 'interactive' && info.provider === 'multi') return name;
    }

    // No interactive option — fall back to default resolution
    return this.forProvider(provider);
  }

  /**
   * Collect scaffold descriptors from all registered backends.
   *
   * Calls the static `scaffold(context)` method on every backend
   * class that defines one. Returns a flat array of descriptors
   * that `workspace.prepare()` can write generically.
   *
   * @param {object} [context] - Agent context for env/token injection.
   * @returns {object[]} Array of scaffold descriptors.
   */
  scaffoldAll(context) {
    const descriptors = [];
    for (const [, info] of this.backends) {
      if (typeof info.cls?.scaffold === 'function') {
        const descriptor = info.cls.scaffold(context);
        if (descriptor) descriptors.push(descriptor);
      }
    }
    return descriptors;
  }

  /**
   * Collect config path metadata from all registered backends.
   *
   * Returns the union of `configs` entries from all backend scaffold
   * descriptors — used by the start tool to know which files to
   * ensure in the remote repository.
   *
   * @returns {Array<{path: string, marker: string, format: string}>}
   */
  configPaths() {
    const seen = new Set();
    const paths = [];
    for (const [, info] of this.backends) {
      if (typeof info.cls?.scaffold !== 'function') continue;
      const descriptor = info.cls.scaffold();
      if (!descriptor?.configs) continue;
      for (const cfg of descriptor.configs) {
        if (!seen.has(cfg.path)) {
          seen.add(cfg.path);
          paths.push({ path: cfg.path, marker: cfg.marker, format: cfg.format });
        }
      }
    }
    return paths;
  }

  /**
   * Create a backend instance.
   *
   * @param {string} name - Backend name.
   * @param {object} opts - Options passed to the backend constructor.
   * @returns {object} Backend instance.
   * @throws {Error} When the backend is not registered or has no class.
   */
  create(name, opts) {
    const info = this.backends.get(name);
    if (!info) throw new Error(`Unknown backend: "${name}"`);
    if (!info.cls) throw new Error(`Backend "${name}" has no implementation class registered`);
    const agent = new info.cls(opts);
    agent.backend = name;
    return agent;
  }
}

/**
 * Check if a binary exists on PATH.
 *
 * @param {string} binary - Binary name to check.
 * @returns {boolean} True if the binary is on PATH.
 */
function which(binary) {
  try {
    execFileSync('which', [binary], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
