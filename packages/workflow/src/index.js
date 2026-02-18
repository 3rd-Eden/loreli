import { readFile } from 'node:fs/promises';
import Mustache from 'mustache';
import { mark, has, parse } from 'loreli/marker';

export { responder } from './proof-of-life.js';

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
   * Report the current demand signal for this workflow's role.
   *
   * Returns a structured object so the orchestrator can make informed
   * scaling decisions — spawn decisions use `deficit`, cross-role
   * prioritization uses `workload`, and logging uses all three.
   *
   * Subclasses override to compute real values from their hydrated
   * state. The base implementation reports zero demand.
   *
   * @param {string} _repo - Repository in "owner/name" format.
   * @returns {Promise<{workload: number, supply: number, deficit: number}>}
   */
  async demand(_repo) {
    return { workload: 0, supply: 0, deficit: 0 };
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

  // ── Proof of Life ───────────────────────────────────

  /**
   * Post a themed proof-of-life request on an issue/PR.
   *
   * Uses the orchestrator's client identity for scoping and the
   * council-level themed message from the identity's theme. Falls
   * back to an unscoped invisible marker when no client identity
   * is available (e.g. in tests with bare stubs).
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {string} agent - Name of the agent being checked.
   * @returns {Promise<void>}
   */
  async requestProofOfLife(repo, number, agent) {
    const orch = this.orchestrator.sessionId;
    const payload = { agent, ts: String(Date.now()) };
    if (orch) payload.orch = orch;
    const marker = mark('proof-of-life', payload);
    const identity = this.orchestrator.clientIdentity;
    if (!identity) {
      await this.hub.comment(repo, number, marker);
      return;
    }
    const visible = identity.proofOfLife(agent);
    const body = `${visible}\n\n${marker}`;
    const scoped = this.hub.as(identity, 'orchestrator');
    await scoped.comment(repo, number, body);
  }

  /**
   * Post a themed alive response with an embedded machine-readable marker.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {object} identity - Agent identity for hub scoping.
   * @param {string} role - Agent role for hub scoping.
   * @param {{alive: boolean, status: string, details: string, outputLength?: number}} verdict - Health check result.
   * @returns {Promise<void>}
   */
  async respondProofOfLife(repo, number, identity, role, verdict) {
    const marker = mark('alive', {
      agent: identity.name,
      ts: String(Date.now()),
      status: verdict.status
    });
    const visible = `**${identity.name}** is **${verdict.status}** — ${verdict.details}`;
    const body = `${visible}\n\n${marker}`;
    const scoped = this.hub.as(identity, role);
    await scoped.comment(repo, number, body);
  }

  /**
   * Find a pending proof-of-life request for a specific agent.
   *
   * When `orch` is provided, only matches requests posted by that
   * orchestrator session. When omitted, matches any request — used
   * by the responder which answers regardless of who asked.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {string} agent - Agent name to search for.
   * @param {string} [orch] - Orchestrator session ID filter.
   * @returns {Promise<{agent: string, ts: string, orch?: string}|null>} Parsed request data, or null.
   */
  async findProofOfLifeRequest(repo, number, agent, orch) {
    const comments = await this.hub.comments(repo, number);
    for (const c of comments) {
      if (!has(c.body, 'proof-of-life')) continue;
      const data = parse(c.body, 'proof-of-life');
      if (data?.agent !== agent) continue;
      if (orch && data.orch !== orch) continue;
      return data;
    }
    return null;
  }

  /**
   * Find an alive response for a specific agent posted after a given timestamp.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {string} agent - Agent name to search for.
   * @param {number} after - Only match responses with ts greater than this epoch ms.
   * @returns {Promise<{agent: string, ts: string, status: string}|null>} Parsed response, or null.
   */
  async findAliveResponse(repo, number, agent, after) {
    const comments = await this.hub.comments(repo, number);
    for (const c of comments) {
      if (!has(c.body, 'alive')) continue;
      const data = parse(c.body, 'alive');
      if (data?.agent !== agent) continue;
      if (Number(data.ts) > after) return data;
    }
    return null;
  }

  /**
   * Check whether an issue/PR has any GitHub comment within the timeout window.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {number} timeout - Maximum age in ms for activity to be considered recent.
   * @returns {Promise<boolean>}
   */
  async hasRecentActivity(repo, number, timeout) {
    const comments = await this.hub.comments(repo, number);
    const cutoff = Date.now() - timeout;
    return comments.some(function recent(c) {
      return new Date(c.created_at).getTime() > cutoff;
    });
  }

  // ── Optimistic Claim ─────────────────────────────────

  /**
   * Optimistic claim on an issue or PR: post a marker comment, then
   * re-read comments to verify this agent was first.
   *
   * This eliminates the TOCTOU race in the check-then-claim pattern.
   * By claiming first and verifying after, two participants racing on
   * the same item will both post, but only the first poster wins.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {string} type - Marker type (e.g. 'claim', 'review-claim', 'risk-claim').
   * @param {object} identity - Agent identity.
   * @param {string} role - Agent role for hub scoping.
   * @param {string} [visible] - Optional visible text appended after the marker.
   * @returns {Promise<boolean>} True if this agent was the first claimant.
   */
  async claimFirst(repo, number, type, identity, role, visible) {
    const scoped = this.hub.as(identity, role);
    const marker = mark(type, { agent: identity.name });
    const body = visible ? `${marker}\n${visible}` : marker;
    await scoped.comment(repo, number, body);

    // Re-read all comments and find the first with this marker type.
    // The first poster wins — all others back off.
    const comments = await this.hub.comments(repo, number);
    const first = comments.find(function isClaim(c) { return has(c.body, type); });
    return parse(first?.body, type)?.agent === identity.name;
  }

  /**
   * Optimistic claim on a discussion: post a marker comment, then
   * re-read discussion comments to verify this agent was first.
   *
   * Identical pattern to {@link claimFirst} but uses the discussion
   * comment API (node IDs, GraphQL) instead of issue/PR comments.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Discussion number (for reading).
   * @param {string} discId - Discussion node ID (for posting).
   * @param {string} type - Marker type (e.g. 'review-claim').
   * @param {object} identity - Agent identity.
   * @param {string} role - Agent role for hub scoping.
   * @param {string} [visible] - Optional visible text appended after the marker.
   * @returns {Promise<boolean>} True if this agent was the first claimant.
   */
  async claimFirstDiscussion(repo, number, discId, type, identity, role, visible) {
    const scoped = this.hub.as(identity, role);
    const marker = mark(type, { agent: identity.name });
    const body = visible ? `${marker}\n${visible}` : marker;
    await scoped.discussionComment(discId, body);

    const full = await this.hub.discussion(repo, number);
    const first = full.comments?.find(function isClaim(c) { return has(c.body, type); });
    return parse(first?.body, type)?.agent === identity.name;
  }
}
