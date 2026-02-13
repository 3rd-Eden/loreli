import { BaseHub } from './base.js';
import { GitHubHub } from './github.js';
export { definitions } from './labels.js';

export { BaseHub, GitHubHub };

/**
 * Factory function that creates the appropriate hub implementation
 * based on available tokens or explicit provider option.
 *
 * Token resolution order:
 * 1. Explicit opts.token
 * 2. loreli/config instance (opts.config) — reads through config's resolution chain
 * 3. Environment variable (GITHUB_TOKEN) — direct fallback
 *
 * @param {object} [opts] - Configuration options.
 * @param {string} [opts.provider] - Explicit provider ('github', future 'gitlab').
 * @param {string} [opts.token] - Authentication token.
 * @param {object} [opts.config] - loreli/config instance with a get() method.
 * @returns {import('./base.js').BaseHub} A hub instance.
 * @throws {Error} When no token is available for the selected provider.
 *
 * @example
 * ```js
 * // Auto-detect from environment
 * const h = hub();
 *
 * // With loreli/config — token resolves via config's env layer
 * const h = hub({ config });
 *
 * // Explicit token
 * const h = hub({ provider: 'github', token: 'ghp_...' });
 * ```
 */
export function hub(opts = {}) {
  const provider = opts.provider ?? detect(opts.config);
  const token = opts.token ?? tokenFrom(opts.config, provider);

  if (!token) {
    throw new Error(
      `No token available for provider "${provider}". ` +
      'Set GITHUB_TOKEN (or pass { token } explicitly).'
    );
  }

  switch (provider) {
    case 'github':
      return new GitHubHub({ token });
    default:
      throw new Error(`Unknown hub provider: "${provider}"`);
  }
}

/**
 * Detect the provider from config or environment variables.
 *
 * @param {object} [config] - Optional loreli/config instance.
 * @returns {string} The detected provider name.
 */
function detect(config) {
  if (config?.get?.('github.token')) return 'github';
  if (process.env.GITHUB_TOKEN) return 'github';
  // Future: check GITLAB_TOKEN, GITEA_TOKEN, etc.
  return 'github'; // default
}

/**
 * Resolve the token for a provider, checking config first then env.
 *
 * @param {object} [config] - Optional loreli/config instance.
 * @param {string} provider - The provider name.
 * @returns {string|undefined} The token, or undefined if not set.
 */
function tokenFrom(config, provider) {
  switch (provider) {
    case 'github': return config?.get?.('github.token') ?? process.env.GITHUB_TOKEN;
    default: return undefined;
  }
}
