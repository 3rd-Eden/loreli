import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Mustache from 'mustache';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = join(__dirname, '..', 'prompts');

const VALID_ROLES = ['planner', 'action', 'reviewer'];

/**
 * Defines agent behavior through loaded prompt templates.
 *
 * Templates are Markdown files in packages/agent/prompts/ rendered
 * using Mustache for variable interpolation.
 */
export class Role {
  /**
   * @param {string} name - Role name ('planner' | 'action' | 'reviewer').
   * @throws {Error} When the role name is unknown.
   */
  constructor(name) {
    if (!VALID_ROLES.includes(name)) {
      throw new Error(`Unknown role: "${name}". Valid: ${VALID_ROLES.join(', ')}`);
    }

    /** @type {string} Role name. */
    this.name = name;

    /** @type {string} Path to the prompt template file. */
    this.path = join(PROMPTS_DIR, `${name}.md`);
  }

  /**
   * Load and render the prompt template with variables.
   *
   * @param {object} vars - Template variables.
   * @param {string} vars.name - Agent identity name.
   * @param {string} [vars.provider] - AI provider.
   * @param {string} [vars.model] - Model identifier.
   * @param {string} [vars.repo] - Target repository (owner/name).
   * @param {string} [vars.role] - Agent role.
   * @param {string} [vars.faction] - Theme faction name.
   * @returns {Promise<string>} Rendered prompt text.
   */
  async prompt(vars) {
    const template = await readFile(this.path, 'utf8');
    return Mustache.render(template, { ...vars, role: this.name });
  }
}
