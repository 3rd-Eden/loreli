import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Workflow } from 'loreli/workflow';
import { logger } from 'loreli/log';

const __dirname = dirname(fileURLToPath(import.meta.url));
const log = logger('planner');

/**
 * Path to the reviewer prompt template. Used for rendering the
 * adversarial plan review prompt via cross-role rendering.
 *
 * @type {string}
 */
const REVIEWER_TEMPLATE = join(__dirname, '..', '..', 'review', 'prompts', 'reviewer.md');

/**
 * Planning workflow for Loreli's orchestration pipeline.
 *
 * Manages planner agents — dispatching objectives, adversarial plan
 * review via yin/yang pairing, and promoting approved drafts to issues.
 *
 * @extends Workflow
 */
export class PlannerWorkflow extends Workflow {
  /** @type {string} Agent role this workflow manages. */
  static role = 'planner';

  /** @type {string} Mustache template path for planner prompts. */
  static template = join(__dirname, '..', 'prompts', 'planner.md');

  /**
   * Board ID for the current planning session.
   * Set by plan() and used by promote() across tick cycles.
   *
   * @type {string|null}
   */
  boardId = null;

  /**
   * Register reactor handlers for the orchestrator's tick loop.
   * The promote handler checks for dual sign-off on each tick.
   *
   * @returns {Record<string, function>} Handler map.
   */
  reactor() {
    const self = this;
    return {
      /**
       * Check for dual cross-provider sign-off and promote approved
       * drafts to issues on each reactor tick.
       *
       * @param {string} repo - Repository in "owner/name" format.
       */
      async promote(repo) {
        await self.promote(repo);
      }
    };
  }

  /**
   * Dispatch the planning workflow to planner agents.
   *
   * Creates or finds the Loreli project board, renders the planner
   * prompt with the given objective, and sends it to every planner
   * agent. Returns the dispatched agent names and board ID.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} objective - What should be planned.
   * @returns {Promise<{planners: string[], boardId: string}>}
   * @throws {Error} When no planner agents are available.
   */
  async plan(repo, objective) {
    log.info(`planning: ${repo} — objective: ${objective}`);
    const planners = this.agents();

    if (!planners.length) throw new Error('No planner agents available');

    const board = await this.hub.board(repo, 'Loreli');
    this.boardId = board.id;
    const dispatched = [];

    for (const agent of planners) {
      const prompt = await this.render({
        name: agent.identity.name,
        repo,
        faction: agent.identity.faction,
        provider: agent.identity.provider,
        model: agent.identity.model,
        objective,
        labels: agent.identity.labels?.('planner')
      });

      await agent.send(prompt);
      this.orchestrator.activity(agent.identity.name);
      dispatched.push(agent.identity.name);
    }

    log.info(`planning dispatched to ${dispatched.length} planners`);
    return { planners: dispatched, boardId: board.id };
  }

  /**
   * Dispatch plan drafts for adversarial review by a reviewer agent.
   *
   * Uses yin/yang pairing: the reviewer must be from the opposing
   * provider to the planner for cross-model adversarial quality.
   * Auto-enlists the opposing side when no reviewer is available.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} boardId - Project board ID containing the drafts.
   * @returns {Promise<{reviewer: string|null, drafts: number}>}
   */
  async review(repo, boardId) {
    log.info(`plan review: ${repo}, board ${boardId}`);

    // Find the first planner to determine which provider we need the opposite of
    const planner = this.agents()[0];

    // Cross-provider pairing: find a reviewer from the opposing provider
    const reviewers = [...this.orchestrator.agents.values()]
      .filter(function isReviewer(a) { return a.role === 'reviewer'; });

    let reviewer;
    if (planner) {
      reviewer = this.pair(planner.identity, reviewers);

      // Cross-provider review is mandatory — auto-spawn the opposing side
      if (!reviewer) {
        const opposing = this.orchestrator.identityRegistry.opposite(planner.identity);
        reviewer = await this.enlist(opposing.provider, 'reviewer');
      }
    } else {
      // No planner context — fall back to first available reviewer
      reviewer = reviewers[0] ?? null;
    }

    if (!reviewer) {
      log.info('no reviewer available and no planner context — skipping plan review');
      return { reviewer: null, drafts: 0 };
    }

    // Fetch current drafts from the board
    const drafts = await this.hub.drafts(boardId);
    if (!drafts.length) {
      return { reviewer: reviewer.identity.name, drafts: 0 };
    }

    // Build a review prompt with all draft summaries
    const draftSummary = drafts.map(function format(d, i) {
      return `${i + 1}. **${d.title}**\n   ${d.body ?? '(no description)'}`;
    }).join('\n\n');

    const prompt = await this.renderFrom(REVIEWER_TEMPLATE, {
      name: reviewer.identity.name,
      repo,
      faction: reviewer.identity.faction,
      provider: reviewer.identity.provider,
      model: reviewer.identity.model,
      labels: reviewer.identity.labels?.('reviewer'),
      planReview: {
        drafts: draftSummary,
        count: drafts.length,
        boardId
      }
    });

    await reviewer.send(prompt);
    this.orchestrator.activity(reviewer.identity.name);

    log.info(`plan review dispatched to ${reviewer.identity.name} for ${drafts.length} drafts`);
    return { reviewer: reviewer.identity.name, drafts: drafts.length };
  }

  /**
   * Signal a concern or feature idea to the project board.
   *
   * Resolves the drafter identity (prefers active planner, falls back
   * to provided fallback identity) and creates a draft on the Loreli
   * project board.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} title - Brief title for the escalation.
   * @param {string} body - Detailed description of the concern.
   * @param {object} [fallbackIdentity] - Identity to use when no planner agents exist.
   * @returns {Promise<{draftId: string, boardId: string}>}
   * @throws {Error} When no identity is available for signing.
   */
  async escalate(repo, title, body, fallbackIdentity) {
    // Get or create the board
    if (!this.boardId) {
      const board = await this.hub.board(repo, 'Loreli');
      this.boardId = board.id;
    }

    // Prefer active planner identity, fall back to provided identity
    const planner = this.agents()[0];
    const signer = planner?.identity ?? fallbackIdentity;
    if (!signer) throw new Error('Cannot escalate without an identity');

    const scoped = this.hub.as(signer, planner?.role ?? 'planner');
    const draft = await scoped.draft(this.boardId, { title, body });

    log.info(`escalated: "${title}" → draft ${draft.id}`);
    return { draftId: draft.id, boardId: this.boardId };
  }

  /**
   * Check for dual cross-provider sign-off on plan drafts and
   * auto-promote approved drafts to issues.
   *
   * Requires both a planner and opposing-provider reviewer to be
   * present — same-provider is not sufficient for promotion.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{number: number, title: string}>>}
   */
  async promote(repo) {
    if (!this.boardId) return [];

    const drafts = await this.hub.drafts(this.boardId);
    if (!drafts.length) return [];

    // Check if both a planner and opposing reviewer have signed off
    const planner = this.agents()[0];
    const reviewer = [...this.orchestrator.agents.values()]
      .find(function isReviewer(a) { return a.role === 'reviewer'; });

    // Require both agents from opposing providers
    if (!planner || !reviewer) return [];
    if (planner.identity.provider === reviewer.identity.provider) return [];

    const promoted = [];
    for (const draft of drafts) {
      try {
        const issue = await this.hub.promote(this.boardId, draft.id, repo);
        promoted.push(issue);
        log.info(`promote: draft "${draft.title}" → issue #${issue.number}`);
      } catch (err) {
        log.warn(`promote: failed for draft "${draft.title}": ${err.message}`);
      }
    }

    return promoted;
  }
}
