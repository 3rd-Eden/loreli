import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { logger } from 'loreli/log';
import defaults from './defaults.js';
import { validate } from './schema.js';

const log = logger('config');

export { defaults };
export { validate };
export * as check from './validate.js';

/**
 * Load a `.env` file into `process.env` using Node's built-in parser.
 * Variables already present in `process.env` are not overwritten.
 *
 * @param {string} [path='.env'] - Absolute or relative path to the env file.
 * @returns {boolean} True if the file was loaded, false if it does not exist.
 */
export function loadEnv(path = '.env') {
  try {
    process.loadEnvFile(resolve(path));
    return true;
  } catch (err) {
    // ENOENT means the file simply doesn't exist — not an error worth surfacing
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Centralized configuration for Loreli.
 *
 * Resolution order (highest priority wins):
 * 1. Start tool params (via merge())
 * 2. loreli.yml from target repo (via load())
 * 3. Environment variables
 * 4. Built-in defaults
 *
 * @example
 * ```js
 * const config = new Config();
 * await config.load(hub, 'owner/repo');
 * config.merge({ theme: 'pokemon' });
 * config.get('theme');           // 'pokemon'
 * config.get('timeouts.stall');  // 600000
 * ```
 */
export class Config {
  constructor() {
    /** @type {object} Values from loreli.yml (validated). */
    this.file = {};

    /** @type {object} Values from start params (overrides). */
    this.overrides = {};

    /** @type {boolean} Whether loreli.yml was found in the repo. */
    this.found = false;
  }

  /**
   * Load config from a target repo via hub.read().
   * Returns gracefully if the file does not exist or is unparseable.
   *
   * @param {object} hub - Hub instance with a read() method.
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} [path='loreli.yml'] - File path within the repo.
   * @returns {Promise<boolean>} True if config was found and parsed, false otherwise.
   */
  async load(hub, repo, path = 'loreli.yml') {
    try {
      const result = await hub.read(repo, path);
      const raw = parse(result.content);
      this.file = validate(raw);
      this.found = true;
    } catch (err) {
      if (err?.status !== 404 && err?.code !== 'ENOENT') {
        log.warn(`config load failed for ${repo}/${path}: ${err.message}`);
      }
      this.file = {};
      this.found = false;
    }
    return this.found;
  }

  /**
   * Load config from a local loreli.yml path.
   * Returns gracefully if the file does not exist or is unparseable.
   *
   * @param {string} [path='loreli.yml'] - Absolute or relative file path.
   * @returns {boolean} True if config was found and parsed, false otherwise.
   */
  loadLocal(path = 'loreli.yml') {
    try {
      const content = readFileSync(resolve(path), 'utf8');
      const raw = parse(content);
      this.file = validate(raw);
      this.found = true;
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        log.warn(`config loadLocal failed for ${path}: ${err.message}`);
      }
      this.file = {};
      this.found = false;
    }

    return this.found;
  }

  /**
   * Merge start params or other overrides on top.
   * Nested objects are shallow-merged one level deep.
   *
   * @param {object} overrides - Plain object of override values.
   */
  merge(overrides) {
    if (!overrides || typeof overrides !== 'object') return;
    this.overrides = validate(overrides);
  }

  /**
   * Resolve a config value through all layers.
   * Supports dot-notation for nested keys (e.g. 'merge.hitl').
   *
   * Resolution: overrides > file > env > defaults.
   *
   * @param {string} path - Dot-notation key path.
   * @returns {*} The resolved value.
   */
  get(path) {
    const parts = path.split('.');

    // Check overrides first
    const fromOverrides = dig(this.overrides, parts);
    if (fromOverrides !== undefined) return fromOverrides;

    // Check file layer
    const fromFile = dig(this.file, parts);
    if (fromFile !== undefined) return fromFile;

    // Check environment variables
    const fromEnv = env(path);
    if (fromEnv !== undefined) return fromEnv;

    // Fall through to defaults
    return dig(defaults, parts);
  }

  /**
   * Serialize the fully resolved config to a plain object.
   * Walks every default key and resolves each through the layer chain.
   *
   * @returns {object} Fully resolved config.
   */
  toJSON() {
    return walk(defaults, '', this);
  }
}

/**
 * Recursively resolve all keys in a template object.
 * Uses the default object as a schema to know which keys to resolve.
 *
 * @param {object} template - Defaults object defining the key structure.
 * @param {string} prefix - Dot-notation prefix for nested keys.
 * @param {Config} config - Config instance to resolve through.
 * @returns {object} Resolved object.
 */
function walk(template, prefix, config) {
  const out = {};

  for (const [key, value] of Object.entries(template)) {
    const path = prefix ? `${prefix}.${key}` : key;

    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = walk(value, path, config);
    } else {
      out[key] = config.get(path);
    }
  }

  return out;
}

/**
 * Navigate into a nested object using an array of key segments.
 *
 * @param {object} obj - Object to navigate.
 * @param {string[]} parts - Key segments.
 * @returns {*} The value at the path, or undefined.
 */
function dig(obj, parts) {
  let current = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

/**
 * Map config paths to environment variable names.
 * Only a subset of config values are env-overridable.
 *
 * @param {string} path - Config path (dot-notation).
 * @returns {*} Parsed env value, or undefined.
 */
function env(path) {
  const mapping = {
    repo: 'LORELI_REPO',
    'log.level': 'LORELI_LOG_LEVEL',
    'github.token': 'GITHUB_TOKEN'
  };

  const varName = mapping[path];
  if (!varName) return undefined;

  const value = process.env[varName];
  if (value === undefined) return undefined;

  return value;
}
