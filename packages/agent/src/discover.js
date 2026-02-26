import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { logger } from 'loreli/log';

const execFile = promisify(execFileCb);
const log = logger('discover');

/**
 * Known tiers in priority order (lowest capability first).
 * @type {string[]}
 */
const TIERS = ['fast', 'balanced', 'powerful'];

/**
 * Detect AI provider from a cursor-agent model ID.
 *
 * @param {string} id - Model identifier.
 * @returns {'openai'|'anthropic'|null} Provider, or null for unsupported models.
 */
function provider(id) {
  if (/^(gpt-|o[34]|codex-)/.test(id)) return 'openai';
  if (/^(opus-|sonnet-|haiku-|claude-)/.test(id)) return 'anthropic';
  return null;
}

/**
 * Patterns that force a model into a specific tier.
 * Checked in order — first match wins.
 * @type {Array<{pattern: RegExp, tier: string}>}
 */
const TIER_RULES = [
  { pattern: /-(low|mini)\b/, tier: 'fast' },
  { pattern: /^haiku-/, tier: 'fast' },
  { pattern: /\bflash\b/, tier: 'fast' },
  { pattern: /-(xhigh|max)\b/, tier: 'powerful' },
  { pattern: /^opus-/, tier: 'powerful' },
  { pattern: /^o3\b/, tier: 'powerful' },
  { pattern: /-high\b/, tier: 'powerful' }
];

/**
 * Classify a model ID into a capability tier.
 *
 * @param {string} id - Model identifier.
 * @returns {string} Tier name ('fast', 'balanced', or 'powerful').
 */
function tier(id) {
  for (const rule of TIER_RULES) {
    if (rule.pattern.test(id)) return rule.tier;
  }
  return 'balanced';
}

/**
 * Parse the structured output of `cursor-agent --list-models`.
 *
 * Each line is `id - Human Name` with optional `(default)` or `(current)` markers.
 * Only models from supported providers (openai, anthropic) are returned.
 *
 * @param {string} output - Raw stdout from `cursor-agent --list-models`.
 * @returns {Array<{id: string, name: string, provider: string, tier: string, marker: string|null}>}
 */
export function parseCursor(output) {
  const models = [];
  for (const line of output.split('\n')) {
    const match = line.match(/^(\S+)\s+-\s+(.+?)(?:\s+\((default|current)\))?\s*$/);
    if (!match) continue;

    const [, id, name, marker] = match;
    const p = provider(id);
    if (!p) continue;

    models.push({
      id,
      name: name.trim(),
      provider: p,
      tier: tier(id),
      marker: marker ?? null
    });
  }
  return models;
}

/**
 * Build a tier map from a flat list of discovered models.
 *
 * Groups models by provider, then for each tier picks the best candidate:
 * models marked as `default` or `current` are preferred, then the
 * lexicographically last ID (usually the latest generation).
 *
 * @param {Array<{id: string, provider: string, tier: string, marker: string|null}>} models
 * @returns {Record<string, Record<string, string>>} `{ fast: { openai: 'gpt-...', anthropic: '...' }, ... }`
 */
export function tiers(models) {
  const grouped = {};
  for (const m of models) {
    const key = `${m.provider}:${m.tier}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(m);
  }

  const result = {};
  for (const t of TIERS) {
    for (const prov of ['openai', 'anthropic']) {
      const candidates = grouped[`${prov}:${t}`];
      if (!candidates?.length) continue;

      const best = candidates.find(function marked(m) { return m.marker; })
        ?? candidates.sort(function latest(a, b) { return b.id.localeCompare(a.id); })[0];

      if (!result[t]) result[t] = {};
      result[t][prov] = best.id;
    }
  }
  return result;
}

/**
 * Discover available models from cursor-agent CLI.
 *
 * @returns {Promise<{models: object[], tiers: object}|null>} Discovery result, or null on failure.
 */
export async function discoverCursor() {
  try {
    const { stdout } = await execFile('cursor-agent', ['--list-models'], {
      timeout: 10000,
      maxBuffer: 64 * 1024
    });

    const models = parseCursor(stdout);
    if (!models.length) {
      log.warn('cursor-agent --list-models returned no supported models');
      return null;
    }

    log.info(`cursor: discovered ${models.length} models`);
    return { models, tiers: tiers(models) };
  } catch (err) {
    log.warn(`cursor model discovery failed: ${err.message}`);
    return null;
  }
}

/**
 * Run model discovery for all available backends.
 *
 * Only cursor-agent supports runtime discovery via `--list-models`.
 * Claude uses stable aliases (haiku/sonnet/opus) that auto-resolve.
 * Codex accepts any OpenAI model name — no discovery needed.
 *
 * Results are cached on the registry for use during model resolution.
 *
 * @param {import('./backends/index.js').BackendRegistry} registry - Backend registry with discovered binaries.
 * @returns {Promise<Map<string, {models: object[], tiers: object}>>} Per-backend discovery results.
 */
export async function discover(registry) {
  const cache = new Map();

  if (registry.discovered.has('cursor')) {
    const result = await discoverCursor();
    if (result) cache.set('cursor', result);
  }

  return cache;
}

/**
 * Check if a resolved model ID exists in the discovered model list.
 *
 * @param {string} model - Resolved model identifier.
 * @param {string} backend - Backend name.
 * @param {Map<string, {models: object[]}>} discovered - Discovery cache.
 * @returns {boolean} True if the model is known or discovery is unavailable.
 */
export function validate(model, backend, discovered) {
  const entry = discovered?.get(backend);
  if (!entry?.models?.length) return true;
  return entry.models.some(function known(m) { return m.id === model; });
}
