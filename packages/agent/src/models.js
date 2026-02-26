import { defaults } from 'loreli/config';
import { validate as validateModel } from './discover.js';
import { logger } from 'loreli/log';

const log = logger('models');

/**
 * Resolve a model alias to a concrete model identifier.
 *
 * Resolution order:
 *  1. Config layer: `config.get('backends.{backend}.models.{alias}.{provider}')`
 *  2. Discovery layer: runtime-discovered models classified into tiers
 *  3. Built-in defaults: `defaults.backends[backend].models[alias][provider]`
 *  4. Pass-through: return the alias string unchanged (exact model IDs)
 *
 * When discovery data is available, the resolved model is validated
 * against the known model list. Invalid models trigger a warning and
 * fall back to the backend's default discovered model.
 *
 * @param {string} alias - Alias ('fast', 'balanced', 'powerful') or exact model string.
 * @param {string} backend - Backend name ('claude', 'codex', 'cursor').
 * @param {string} provider - AI provider ('openai' | 'anthropic').
 * @param {object} [config] - Config instance with a `get()` method.
 * @param {Map} [discovered] - Discovery cache from BackendRegistry.
 * @returns {string} Resolved model identifier.
 */
export function resolve(alias, backend, provider, config, discovered) {
  const fromConfig = config?.get?.(`backends.${backend}.models.${alias}.${provider}`);
  if (fromConfig) return fromConfig;

  const fromDiscovery = discovered?.get(backend)?.tiers?.[alias]?.[provider];
  if (fromDiscovery) return fromDiscovery;

  const fallback = defaults.backends?.[backend]?.models?.[alias]?.[provider];
  if (fallback) {
    if (discovered && !validateModel(fallback, backend, discovered)) {
      log.warn(`model "${fallback}" (${alias}/${backend}/${provider}) not found in discovered models — using backend default`);
      const def = discovered.get(backend)?.models?.find(function isDefault(m) { return m.marker === 'default'; });
      if (def) return def.id;
    }
    return fallback;
  }

  // Pass-through for exact model strings
  return alias;
}

/**
 * Env var prefixes relevant to each backend. Used to inherit
 * process.env vars so launcher scripts in tmux get the right
 * proxy URLs, auth tokens, and feature flags.
 *
 * @type {Record<string, string[]>}
 */
const PREFIXES = {
  claude: ['ANTHROPIC_', 'CLAUDE_'],
  codex: ['OPENAI_', 'CODEX_'],
  cursor: ['ANTHROPIC_', 'OPENAI_', 'CLAUDE_', 'CURSOR_']
};

/**
 * Collect process.env vars matching a backend's known prefixes.
 *
 * @param {string} backend - Backend name.
 * @returns {object} Matching env vars from process.env.
 */
function inherit(backend) {
  const prefixes = PREFIXES[backend] ?? [];
  if (!prefixes.length) return {};

  const result = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value && prefixes.some(function match(p) { return key.startsWith(p); })) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Retrieve backend-specific environment variables.
 *
 * Merges two layers:
 *  1. Inherited: process.env vars matching the backend's known prefixes
 *     (e.g. ANTHROPIC_BASE_URL, CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS)
 *  2. Config overrides: `backends.{backend}.env` from loreli.yml
 *
 * Config values take precedence over process.env when keys collide.
 * Returns undefined when no vars are collected from either layer.
 *
 * @param {string} backend - Backend name ('claude', 'codex', 'cursor').
 * @param {object} [config] - Config instance with a `get()` method.
 * @returns {object|undefined} Merged environment variables, or undefined if empty.
 */
export function env(backend, config) {
  const inherited = inherit(backend);

  const configured = config?.get?.(`backends.${backend}.env`);
  const overrides = (configured && typeof configured === 'object') ? configured : {};

  // Config overrides process.env
  const merged = { ...inherited, ...overrides };
  if (!Object.keys(merged).length) return undefined;
  return merged;
}

/**
 * Format an env object into shell export lines for launcher scripts.
 *
 * Returns an empty string when no env is configured, keeping the
 * launcher script clean. Values are single-quoted to prevent expansion.
 *
 * @param {object|undefined} vars - Key/value environment map.
 * @returns {string} Shell export statements (with trailing newline), or empty string.
 */
export function format(vars) {
  if (!vars || !Object.keys(vars).length) return '';
  return Object.entries(vars)
    .map(function line([k, v]) { return `export ${k}='${v}'`; })
    .join('\n') + '\n';
}

/**
 * Format an env object as a single-line shell export string.
 *
 * Designed for inline use with tmux commands — no newlines, exports
 * joined with ` && `. Values are single-quoted to prevent expansion.
 *
 * @param {object|undefined} vars - Key/value environment map.
 * @returns {string} Inline export string, or empty string when no vars.
 */
export function inline(vars) {
  if (!vars || !Object.keys(vars).length) return '';
  return Object.entries(vars)
    .map(function line([k, v]) { return `export ${k}='${v}'`; })
    .join(' && ');
}

/**
 * List all known aliases for a given backend.
 *
 * When a config instance is provided, reads alias keys from config's
 * backend models. Otherwise falls back to built-in defaults.
 *
 * @param {string} backend - Backend name ('claude', 'codex', 'cursor').
 * @param {object} [config] - Config instance with a `get()` method.
 * @returns {string[]} Array of alias names.
 */
export function list(backend, config) {
  if (!backend) throw new Error('models.list() requires a backend name');

  const models = config?.get?.(`backends.${backend}.models`);
  if (models && typeof models === 'object') return Object.keys(models);

  const fallback = defaults.backends?.[backend]?.models;
  if (fallback) return Object.keys(fallback);

  return [];
}
