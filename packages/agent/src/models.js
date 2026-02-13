/**
 * Model resolution aliases.
 *
 * Maps human-friendly aliases to provider-specific model identifiers.
 * Users can pass these aliases to the `add_agent` tool's model parameter.
 * Exact model strings bypass resolution entirely.
 *
 * @type {Record<string, Record<string, string>>}
 */
const aliases = {
  fast: {
    anthropic: 'claude-sonnet-4-20250514',
    openai: 'gpt-4o-mini'
  },
  balanced: {
    anthropic: 'claude-sonnet-4-20250514',
    openai: 'gpt-4o'
  },
  powerful: {
    anthropic: 'claude-opus-4-20250514',
    openai: 'o3'
  }
};

/**
 * Resolve a model alias to a concrete model identifier.
 *
 * If the input matches a known alias, returns the provider-specific model.
 * Otherwise, returns the input unchanged (pass-through for exact strings).
 *
 * @param {string} model - Alias ('fast', 'balanced', 'powerful') or exact model string.
 * @param {string} provider - AI provider ('openai' | 'anthropic').
 * @returns {string} Resolved model identifier.
 */
export function resolve(model, provider) {
  const alias = aliases[model];
  if (alias?.[provider]) return alias[provider];
  return model;
}

/**
 * List all known aliases.
 *
 * @returns {string[]} Array of alias names.
 */
export function list() {
  return Object.keys(aliases);
}

/**
 * Lazily-built map of full model identifiers to human-readable display names.
 * @type {Map<string, string>|null}
 */
let displayMap = null;

/**
 * Build the display name mapping.
 * Known model identifiers map to their human-friendly short names.
 *
 * @returns {Map<string, string>}
 */
function buildDisplayMap() {
  const map = new Map();
  map.set('claude-sonnet-4-20250514', 'claude-sonnet-4');
  map.set('claude-opus-4-20250514', 'claude-opus-4');
  map.set('gpt-4o-mini', 'gpt-4o-mini');
  map.set('gpt-4o', 'gpt-4o');
  map.set('o3', 'o3');
  return map;
}

/**
 * Convert a full API model identifier to a human-readable display name.
 *
 * Uses explicit mappings for known models and falls back to stripping
 * trailing date suffixes (e.g. `-20250514`).
 *
 * @param {string} model - Full model identifier.
 * @returns {string} Human-readable model name.
 */
export function display(model) {
  if (!displayMap) displayMap = buildDisplayMap();
  if (displayMap.has(model)) return displayMap.get(model);
  // Fallback: strip trailing -YYYYMMDD date suffix
  return model.replace(/-\d{8}$/, '');
}
