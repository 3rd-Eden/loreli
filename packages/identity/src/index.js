import transformers from './themes/transformers.js';
import pokemon from './themes/pokemon.js';
import marvel from './themes/marvel.js';
import digimon from './themes/digimon.js';
import { display } from '../../agent/src/models.js';

/**
 * @typedef {{yang: {faction: string, names: string[]}, yin: {faction: string, names: string[]}}} ThemeData
 */

/**
 * All supported themes indexed by name.
 *
 * @type {Record<string, ThemeData>}
 */
const themes = { transformers, pokemon, marvel, digimon };

/**
 * Provider-to-side mapping. OpenAI is yang, Anthropic is yin.
 *
 * @type {Record<string, 'yang'|'yin'>}
 */
const sides = {
  openai: 'yang',
  anthropic: 'yin'
};

/**
 * Reverse mapping: given a side, return the opposing provider.
 *
 * @type {Record<string, string>}
 */
const opposites = {
  openai: 'anthropic',
  anthropic: 'openai'
};

/**
 * Represents a unique, themed agent identity.
 *
 * Names follow `{character}-{instance}` format where instance increments
 * per reuse (e.g. optimus-0, optimus-1).
 */
export class Identity {
  /**
   * @param {object} opts
   * @param {string} opts.name - Character name (e.g. 'optimus').
   * @param {number} opts.instance - Instance counter.
   * @param {string} opts.faction - Faction name (e.g. 'autobots').
   * @param {string} opts.provider - AI provider ('openai' | 'anthropic').
   * @param {string} opts.model - Model identifier.
   * @param {string} opts.theme - Theme name.
   */
  constructor({ name, instance, faction, provider, model, theme }) {
    /** @type {string} The raw character name without instance suffix. */
    this.character = name;

    /** @type {number} Instance counter for this character. */
    this.instance = instance;

    /** @type {string} Full identity name: `{character}-{instance}`. */
    this.name = `${name}-${instance}`;

    /** @type {string} Faction name (e.g. 'autobots', 'decepticons'). */
    this.faction = faction;

    /** @type {string} AI provider ('openai' | 'anthropic'). */
    this.provider = provider;

    /** @type {string} Model identifier. */
    this.model = model ?? '';

    /** @type {string} Theme name. */
    this.theme = theme;
  }

  /**
   * Serialize for JSON storage.
   *
   * @returns {object} Plain object representation.
   */
  toJSON() {
    return {
      name: this.name,
      character: this.character,
      instance: this.instance,
      faction: this.faction,
      provider: this.provider,
      model: this.model,
      theme: this.theme
    };
  }

  /**
   * Generate GitHub labels that identify this agent.
   * Model names are converted to human-readable display names
   * (e.g. 'claude-sonnet-4' instead of 'claude-sonnet-4-20250514').
   *
   * @param {string} [role] - Agent role to include as label.
   * @returns {string[]} Label names for GitHub issues/PRs.
   */
  labels(role) {
    const result = ['loreli', `provider:${this.provider}`];
    if (this.model) result.push(`model:${display(this.model)}`);
    if (role) result.push(`role:${role}`);
    return result;
  }
}

/**
 * Tracks active/inactive agent names and manages identity assignment.
 *
 * Each Registry instance maintains its own state, making it safe to
 * create per-session registries.
 */
export class Registry {
  constructor() {
    /**
     * Active identities keyed by their full name.
     * @type {Map<string, Identity>}
     */
    this.identities = new Map();

    /**
     * Tracks which character names have been used per theme+side,
     * and how many times (for instance numbering).
     * Key: `${theme}:${side}:${character}`, Value: use count.
     * @type {Map<string, number>}
     */
    this.usage = new Map();

    /**
     * Index of the next character to assign per theme+side.
     * Key: `${theme}:${side}`, Value: index into the names array.
     * @type {Map<string, number>}
     */
    this.cursors = new Map();
  }

  /**
   * Acquire a new identity for a given theme and provider.
   *
   * Characters are assigned round-robin. When all characters have
   * been used once, the instance counter increments and the cycle
   * starts again (e.g. optimus-0, then optimus-1).
   *
   * @param {string} theme - Theme name ('transformers', 'pokemon', etc.).
   * @param {string} provider - AI provider ('openai' | 'anthropic').
   * @param {string} [model] - Model identifier.
   * @returns {Identity} The assigned identity.
   * @throws {Error} If theme or provider is unknown.
   */
  acquire(theme, provider, model) {
    const data = themes[theme];
    if (!data) throw new Error(`Unknown theme: "${theme}". Valid: ${Object.keys(themes).join(', ')}`);

    const side = sides[provider];
    if (!side) throw new Error(`Unknown provider: "${provider}". Valid: ${Object.keys(sides).join(', ')}`);

    const { faction, names } = data[side];
    const cursorKey = `${theme}:${side}`;
    const cursor = this.cursors.get(cursorKey) ?? 0;
    const charIndex = cursor % names.length;
    const character = names[charIndex];

    // Track usage for instance numbering
    const usageKey = `${theme}:${side}:${character}`;
    const instance = this.usage.get(usageKey) ?? 0;
    this.usage.set(usageKey, instance + 1);

    // Advance cursor
    this.cursors.set(cursorKey, cursor + 1);

    const identity = new Identity({
      name: character,
      instance,
      faction,
      provider,
      model,
      theme
    });

    this.identities.set(identity.name, identity);
    return identity;
  }

  /**
   * Release an identity back to the pool.
   *
   * @param {Identity} identity - The identity to release.
   */
  release(identity) {
    this.identities.delete(identity.name);
  }

  /**
   * Get all currently active identities.
   *
   * @returns {Identity[]} Array of active identities.
   */
  active() {
    return [...this.identities.values()];
  }

  /**
   * Resolve the opposing provider and faction for yin/yang pairing.
   *
   * @param {Identity} identity - The identity to find the opposite for.
   * @returns {{provider: string, faction: string}} Opposing provider and faction.
   */
  opposite(identity) {
    const oppProvider = opposites[identity.provider];
    const oppSide = sides[oppProvider];
    const data = themes[identity.theme];
    const { faction } = data[oppSide];
    return { provider: oppProvider, faction };
  }
}
