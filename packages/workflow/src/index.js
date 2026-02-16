import { readFile } from 'node:fs/promises';
import Mustache from 'mustache';

/**
 * Abstract base class for role-specific workflow packages.
 *
 * Subclasses must define `static role` (the agent role name) and
 * `static template` (absolute path to the Mustache prompt file).
 * They implement `reactor()` and `events()` to register handlers
 * with the orchestrator's tick loop and EventEmitter respectively.
 *
 * This class absorbs the template rendering responsibility from the
 * deleted `Role` class, adds agent filtering by role, and provides
 * the `renderFrom()` method for cross-role rendering (e.g. the
 * review package rendering the action prompt for `forward()`).
 */
export class Workflow {
  /**
   * @param {object} orchestrator - Orchestrator instance with agents Map and identityRegistry.
   * @param {object} hub - GitHub hub instance for API calls.
   */
  constructor(orchestrator, hub) {
    if (!new.target.role) {
      throw new Error('Workflow subclass must define static role');
    }

    /** @type {object} The orchestrator for agent coordination. */
    this.orchestrator = orchestrator;

    /** @type {object} GitHub hub for API calls. */
    this.hub = hub;
  }

  /**
   * Return reactor handler map for the orchestrator's tick loop.
   * Subclasses override to register their specific handlers.
   *
   * @returns {Record<string, Function>} Handler name to async function.
   */
  reactor() {
    return {};
  }

  /**
   * Return event listener map for orchestrator EventEmitter events.
   * Subclasses override to register their specific listeners.
   *
   * @returns {Record<string, Function>} Event name to handler function.
   */
  events() {
    return {};
  }

  /**
   * Filter orchestrator agents to those matching this workflow's role.
   *
   * @returns {object[]} Agents whose role matches this workflow's static role.
   */
  agents() {
    const role = this.constructor.role;
    return [...this.orchestrator.agents.values()]
      .filter(function byRole(a) { return a.role === role; });
  }

  /**
   * Find the opposing-provider match for yin/yang review pairing.
   * Delegates to the orchestrator's identity registry.
   *
   * @param {object} identity - The identity to find an opposite for.
   * @param {object[]} candidates - Objects with an identity property.
   * @returns {object|null} The matching candidate, or null.
   */
  pair(identity, candidates) {
    return this.orchestrator.identityRegistry.pair(identity, candidates);
  }

  /**
   * Create and spawn a new agent via the orchestrator's factory.
   *
   * @param {string} provider - AI provider.
   * @param {string} role - Agent role.
   * @param {object} [opts] - Additional factory options.
   * @returns {Promise<object>} The spawned agent.
   */
  async enlist(provider, role, opts) {
    return this.orchestrator.enlist(provider, role, opts);
  }

  /**
   * Load and render this workflow's prompt template.
   *
   * Automatically injects the workflow's `role` into the template
   * variables so subclasses don't need to pass it explicitly.
   *
   * @param {object} vars - Mustache template variables.
   * @returns {Promise<string>} Rendered prompt text.
   */
  async render(vars) {
    const template = await readFile(this.constructor.template, 'utf8');
    return Mustache.render(template, { ...vars, role: this.constructor.role });
  }

  /**
   * Load and render an arbitrary Mustache template by path.
   *
   * Used for cross-role rendering where one workflow needs another
   * role's prompt (e.g. review rendering the action prompt for forward).
   *
   * @param {string} path - Absolute path to a .md template file.
   * @param {object} vars - Mustache template variables.
   * @returns {Promise<string>} Rendered prompt text.
   */
  async renderFrom(path, vars) {
    const template = await readFile(path, 'utf8');
    return Mustache.render(template, vars);
  }

  /**
   * Write task context to the agent's session in storage.
   *
   * Called by workflows before dispatching an agent so the agent's
   * MCP server can read the task context (discussion ID, PR number,
   * etc.) without the agent needing to pass it as a parameter.
   *
   * No-op when sessionId or storage is not available (e.g. tests
   * without persistent storage).
   *
   * @param {string} agentName - Agent identity name.
   * @param {object} task - Task context object (e.g. { type: 'review_pr', pr: 42 }).
   * @returns {Promise<void>}
   */
  async saveTask(agentName, task) {
    const { storage, sessionId } = this.orchestrator;
    if (!sessionId || !storage) return;

    const data = await storage.load(sessionId, agentName);
    if (!data) return;

    data.task = task;
    await storage.save(sessionId, agentName, data);
  }

  /**
   * Render this workflow's template and send to an agent.
   *
   * @param {object} agent - Target agent with a send() method.
   * @param {object} vars - Mustache template variables.
   * @returns {Promise<void>}
   */
  async dispatch(agent, vars) {
    const prompt = await this.render(vars);
    await agent.send(prompt);
  }
}
