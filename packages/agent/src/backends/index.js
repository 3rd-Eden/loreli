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
   * @returns {string[]} Array of provider names.
   */
  providers() {
    const providerSet = new Set();
    for (const info of this.discovered.values()) {
      if (info.provider !== 'unknown') providerSet.add(info.provider);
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
   * Return the default backend name: 'claude' if available, else the
   * first discovered backend, else throws.
   *
   * @returns {string} Backend name.
   * @throws {Error} When no backends are available.
   */
  defaultBackend() {
    if (this.discovered.has('claude')) return 'claude';

    const first = this.discovered.keys().next();
    if (!first.done) return first.value;

    // Fallback to sampling if nothing else is available
    if (this.backends.has('sampling')) return 'sampling';

    throw new Error('No backends available — install claude or codex CLI');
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
    return new info.cls(opts);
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
