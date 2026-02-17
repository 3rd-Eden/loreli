/**
 * Input validation utilities for tool arguments.
 *
 * Provides strict validation for user-facing inputs before any side effects
 * occur. Mirrors the aggressive validation pattern from claude-code-teams-mcp
 * (name regex, length limits, reserved names, enum checks).
 *
 * All validators throw descriptive errors on invalid input.
 */

/**
 * Regex for valid agent/team names. Alphanumeric, hyphens, underscores only.
 *
 * @type {RegExp}
 */
const NAME_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Maximum length for agent names.
 *
 * @type {number}
 */
const MAX_NAME_LENGTH = 64;

/**
 * Regex for valid repo format: "owner/name".
 *
 * @type {RegExp}
 */
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * Valid agent roles.
 *
 * @type {Set<string>}
 */
const ROLES = new Set(['planner', 'action', 'reviewer']);

/**
 * Valid theme names.
 *
 * @type {Set<string>}
 */
const THEMES = new Set(['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda']);

/**
 * Valid AI providers.
 *
 * @type {Set<string>}
 */
const PROVIDERS = new Set(['openai', 'anthropic', 'multi']);

/**
 * Validate a repository string is in "owner/name" format.
 *
 * @param {string} repo - Repository identifier to validate.
 * @returns {string} The validated repo string.
 * @throws {Error} If the repo format is invalid.
 */
export function repo(repo) {
  if (!repo || typeof repo !== 'string') {
    throw new Error('Repository is required.');
  }
  if (!REPO_RE.test(repo)) {
    throw new Error(`Invalid repository format: "${repo}". Expected "owner/name".`);
  }
  return repo;
}

/**
 * Validate an agent name meets naming requirements.
 *
 * @param {string} name - Agent name to validate.
 * @returns {string} The validated name.
 * @throws {Error} If the name is invalid.
 */
export function name(name) {
  if (!name || typeof name !== 'string') {
    throw new Error('Agent name is required.');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`Agent name too long (${name.length} chars, max ${MAX_NAME_LENGTH}).`);
  }
  if (!NAME_RE.test(name)) {
    throw new Error(`Invalid agent name: "${name}". Use only letters, numbers, hyphens, underscores.`);
  }
  return name;
}

/**
 * Validate an agent role is one of the known roles.
 *
 * @param {string} role - Role to validate.
 * @returns {string} The validated role.
 * @throws {Error} If the role is invalid.
 */
export function role(role) {
  if (!role || typeof role !== 'string') {
    throw new Error('Role is required.');
  }
  if (!ROLES.has(role)) {
    throw new Error(`Invalid role: "${role}". Valid: ${[...ROLES].join(', ')}.`);
  }
  return role;
}

/**
 * Validate a theme name is one of the supported themes.
 *
 * @param {string} theme - Theme to validate.
 * @returns {string} The validated theme.
 * @throws {Error} If the theme is invalid.
 */
export function theme(theme) {
  if (!theme || typeof theme !== 'string') {
    throw new Error('Theme is required.');
  }
  if (!THEMES.has(theme)) {
    throw new Error(`Invalid theme: "${theme}". Valid: ${[...THEMES].join(', ')}.`);
  }
  return theme;
}

/**
 * Validate a provider name is one of the known providers.
 *
 * @param {string} provider - Provider to validate.
 * @returns {string} The validated provider.
 * @throws {Error} If the provider is invalid.
 */
export function provider(provider) {
  if (!provider || typeof provider !== 'string') {
    throw new Error('Provider is required.');
  }
  if (!PROVIDERS.has(provider)) {
    throw new Error(`Invalid provider: "${provider}". Valid: ${[...PROVIDERS].join(', ')}.`);
  }
  return provider;
}

/**
 * Validate a positive number (used for timeouts, PR numbers, etc.).
 *
 * @param {number} value - Number to validate.
 * @param {string} label - Label for error messages.
 * @returns {number} The validated number.
 * @throws {Error} If the value is not a positive number.
 */
export function positive(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number, got: ${value}.`);
  }
  return value;
}
