import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Workflow } from 'loreli/workflow';
import { Identity } from 'loreli/identity';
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
 * Uses GitHub Discussions as the planning primitive. The planner creates
 * discussions in a "Loreli" category, an adversarial reviewer applies
 * labels to approve or request changes, and approved discussions are
 * promoted to real issues for action agents.
 *
 * Labels act as a state machine:
 * - No review label → needs review (dispatched to reviewer)
 * - `loreli:changes-requested` → needs revision (dispatched to planner)
 * - `loreli:approved` → ready for promotion (creates issue, closes discussion)
 *
 * @extends Workflow
 */
export class PlannerWorkflow extends Workflow {
  /** @type {string} Agent role this workflow manages. */
  static role = 'planner';

  /** @type {string} Mustache template path for planner prompts. */
  static template = join(__dirname, '..', 'prompts', 'planner.md');

  /**
   * Discussion category ID for the current planning session.
   * Set by plan() and used across tick cycles.
   *
   * @type {string|null}
   */
  categoryId = null;

  /**
   * Set of discussion numbers currently in-flight for review.
   * Prevents the reactor from re-dispatching the same discussion
   * every tick while a reviewer is still working on it.
   *
   * @type {Set<number>}
   */
  _inflight = new Set();

  /**
   * Revision round counter per discussion. Incremented each time
   * revise() processes a `loreli:changes-requested` discussion.
   * When the count reaches maxRounds, the discussion is
   * auto-approved to break infinite revise/review loops.
   *
   * @type {Map<number, number>}
   */
  _revisionRounds = new Map();

  /**
   * Repository node ID needed for createDiscussion mutation.
   * Stored alongside categoryId during plan().
   *
   * @type {string|null}
   */
  repositoryId = null;

  /**
   * Register reactor handlers for the orchestrator's tick loop.
   *
   * Tick order: revise → review → promote
   * This ordering ensures zero wasted ticks: if a planner finishes
   * revising before the current tick, review dispatches immediately.
   *
   * @returns {Record<string, function>} Handler map.
   */
  reactor() {
    const self = this;
    return {
      async revise(repo) { await self.revise(repo); },
      async review(repo) { await self.review(repo); },
      async promote(repo) { await self.promote(repo); }
    };
  }

  /**
   * Dispatch the planning workflow to planner agents.
   *
   * Finds the "Loreli" discussion category, renders the planner
   * prompt with the given objective, and sends it to every planner
   * agent. Returns the dispatched agent names and category ID.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} objective - What should be planned.
   * @returns {Promise<{planners: string[], categoryId: string}>}
   * @throws {Error} When no planner agents are available.
   */
  async plan(repo, objective) {
    log.info(`planning: ${repo} — objective: ${objective}`);
    const planners = this.agents();

    if (!planners.length) throw new Error('No planner agents available');

    const cat = await this.hub.category(repo, 'Loreli');
    this.categoryId = cat.id;
    this.repositoryId = cat.repositoryId;
    const dispatched = [];

    for (const agent of planners) {
      await this.dispatch(agent, {
        name: agent.identity.name,
        repo,
        faction: agent.identity.faction,
        provider: agent.identity.provider,
        model: agent.identity.model,
        objective,
        labels: agent.identity.labels?.('planner'),
        plan: true,
        categoryId: cat.id,
        repositoryId: cat.repositoryId
      });

      this.orchestrator.activity(agent.identity.name);
      dispatched.push(agent.identity.name);
    }

    log.info(`planning dispatched to ${dispatched.length} planners`);
    return { planners: dispatched, categoryId: cat.id };
  }

  /**
   * Handle discussions with `loreli:changes-requested` label.
   *
   * Runs FIRST in the tick pipeline. For each discussion with changes
   * requested, builds the planner prompt with the original discussion
   * content and all reviewer feedback, then dispatches the planner
   * to revise.
   *
   * The planner updates the discussion body, removes the label,
   * and posts a comment explaining changes. This resets state to
   * "needs review" for the next tick.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{number: number, planner: string}>>}
   */
  async revise(repo) {
    if (!this.categoryId) return [];

    const all = await this.hub.discussions(repo, this.categoryId);
    const needsRevision = all.filter(function changesRequested(d) {
      return !d.closed && d.labels.includes('loreli:changes-requested');
    });

    // Clear in-flight tracking for discussions that now have labels —
    // the reviewer completed their work.
    for (const d of needsRevision) this._inflight.delete(d.number);

    if (!needsRevision.length) return [];

    const planner = this.agents()[0];
    if (!planner) {
      log.info('revise: no planner agent available — skipping');
      return [];
    }

    const revised = [];

    for (const disc of needsRevision) {
      // Fetch full discussion with comments for feedback context
      const full = await this.hub.discussion(repo, disc.number);

      // Write task context so the agent's MCP tools know which discussion to revise
      await this.saveTask(planner.identity.name, {
        type: 'revise_discussion',
        discussion: full.number,
        discussionId: full.id
      });

      await this.dispatch(planner, {
        name: planner.identity.name,
        repo,
        faction: planner.identity.faction,
        provider: planner.identity.provider,
        model: planner.identity.model,
        labels: planner.identity.labels?.('planner'),
        revise: {
          discussionId: full.id,
          number: full.number,
          title: full.title,
          body: full.body,
          comments: full.comments
        },
        categoryId: this.categoryId,
        repositoryId: this.repositoryId
      });

      this.orchestrator.activity(planner.identity.name);
      revised.push({ number: disc.number, planner: planner.identity.name });
      log.info(`revise: dispatched ${planner.identity.name} for discussion #${disc.number}`);
    }

    return revised;
  }

  /**
   * Dispatch discussions without review labels to a reviewer agent.
   *
   * Runs AFTER revise in the tick pipeline. For each unlabeled
   * discussion, renders the reviewer prompt and dispatches an
   * adversarial reviewer from the opposing provider.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<{reviewer: string|null, discussions: number}>}
   */
  async review(repo) {
    if (!this.categoryId) return { reviewer: null, discussions: 0 };

    // Clear stale in-flight entries when no active reviewer exists.
    // Oneshot reviewers may exit after reviewing only some dispatched
    // discussions, leaving unreviewable entries stuck in _inflight forever.
    const active = [...this.orchestrator.agents.values()]
      .filter(function isReviewer(a) { return a.role === 'reviewer'; });

    if (!active.length && this._inflight.size) {
      log.info(`review: clearing ${this._inflight.size} stale in-flight entries — no active reviewer`);
      this._inflight.clear();
    }

    const all = await this.hub.discussions(repo, this.categoryId);
    const self = this;
    const needsReview = all.filter(function unlabeled(d) {
      return !d.closed &&
        !d.labels.includes('loreli:approved') &&
        !d.labels.includes('loreli:changes-requested') &&
        !self._inflight.has(d.number);
    });

    log.debug(`review: ${all.length} total, ${needsReview.length} need review, ${this._inflight.size} in-flight`);

    if (!needsReview.length) return { reviewer: null, discussions: 0 };

    // Find the first planner to determine opposing provider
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
      reviewer = reviewers[0] ?? null;
    }

    if (!reviewer) {
      log.info('review: no reviewer available — skipping');
      return { reviewer: null, discussions: 0 };
    }

    // Dispatch ONE discussion per tick. One-shot agents (Codex) can only
    // handle one prompt at a time — send() kills the previous pane, so
    // dispatching multiple discussions in one tick means only the last
    // prompt is processed. Remaining discussions are picked up on the
    // next tick when this method runs again.
    const disc = needsReview[0];
    this._inflight.add(disc.number);

    const full = await this.hub.discussion(repo, disc.number);

    await this.saveTask(reviewer.identity.name, {
      type: 'review_discussion',
      discussion: full.number,
      discussionId: full.id
    });

    const prompt = await this.renderFrom(REVIEWER_TEMPLATE, {
      name: reviewer.identity.name,
      repo,
      faction: reviewer.identity.faction,
      provider: reviewer.identity.provider,
      model: reviewer.identity.model,
      labels: reviewer.identity.labels?.('reviewer'),
      planReview: {
        discussionId: full.id,
        number: full.number,
        title: full.title,
        body: full.body,
        comments: full.comments
      }
    });

    await reviewer.send(prompt);
    this.orchestrator.activity(reviewer.identity.name);

    log.info(`review: dispatched ${reviewer.identity.name} for 1 discussion (#${disc.number})`);
    return { reviewer: reviewer.identity.name, discussions: 1 };
  }

  /**
   * Promote approved discussions to real issues.
   *
   * Runs LAST in the tick pipeline. For each discussion with the
   * `loreli:approved` label, creates a real issue, posts a closing
   * comment linking to the issue, and closes/locks the discussion.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{number: number, title: string}>>}
   */
  async promote(repo) {
    if (!this.categoryId) return [];

    const all = await this.hub.discussions(repo, this.categoryId);
    const approved = all.filter(function isApproved(d) {
      return !d.closed && d.labels.includes('loreli:approved');
    });

    // Clear in-flight tracking for approved discussions
    for (const d of approved) this._inflight.delete(d.number);

    if (!approved.length) return [];

    // Get a signer for the promotion — prefer planner, fall back to any agent
    const planner = this.agents()[0];
    const signer = planner?.identity ?? this.orchestrator.clientIdentity;
    if (!signer) {
      log.warn('promote: no identity available for signing — skipping');
      return [];
    }

    const scoped = this.hub.as(signer, planner?.role ?? 'planner');
    const promoted = [];

    for (const disc of approved) {
      try {
        // Strip the discussion's existing signature so open() applies
        // exactly one fresh stamp — prevents double-signature on promoted issues.
        const issue = await scoped.open(repo, {
          title: disc.title,
          body: Identity.strip(disc.body)
        });

        // Post closing comment linking to the new issue
        await scoped.discussionComment(disc.id,
          `Promoted to issue #${issue.number}: ${issue.url ?? issue.title}`
        );

        // Close and lock the discussion
        await this.hub.closeDiscussion(disc.id);

        promoted.push({ number: issue.number, title: issue.title });
        log.info(`promote: discussion #${disc.number} → issue #${issue.number}`);
      } catch (err) {
        log.warn(`promote: failed for discussion #${disc.number}: ${err.message}`);
      }
    }

    // Only shut down planners when ALL discussions are resolved (approved+promoted
    // or closed). If any open discussion still needs revision or review, the
    // planner must stay alive to handle it.
    const remaining = all.filter(function unresolved(d) {
      return !d.closed && !d.labels.includes('loreli:approved');
    });

    if (remaining.length === 0) {
      const planners = this.agents();
      for (const p of planners) {
        try {
          await this.orchestrator.shutdown(p.identity.name);
          log.info(`promote: shut down planner ${p.identity.name} — all discussions resolved`);
        } catch (err) {
          log.warn(`promote: failed to shut down ${p.identity.name}: ${err.message}`);
        }
      }
    } else {
      log.info(`promote: ${remaining.length} discussion(s) still open — planners stay alive`);
    }

    return promoted;
  }

  /**
   * Signal a concern or feature idea to the Loreli discussion category.
   *
   * Creates a discussion for adversarial review, rather than directly
   * creating an issue. The discussion goes through the standard
   * review → revise → approve → promote pipeline.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} title - Brief title for the escalation.
   * @param {string} body - Detailed description of the concern.
   * @param {object} [fallbackIdentity] - Identity to use when no planner agents exist.
   * @returns {Promise<{discussionId: string, categoryId: string}>}
   * @throws {Error} When no identity is available for signing.
   */
  async escalate(repo, title, body, fallbackIdentity) {
    // Ensure category is resolved
    if (!this.categoryId) {
      const cat = await this.hub.category(repo, 'Loreli');
      this.categoryId = cat.id;
      this.repositoryId = cat.repositoryId;
    }

    const planner = this.agents()[0];
    const signer = planner?.identity ?? fallbackIdentity;
    if (!signer) throw new Error('Cannot escalate without an identity');

    const scoped = this.hub.as(signer, planner?.role ?? 'planner');
    const disc = await scoped.discuss(repo, {
      title,
      body,
      categoryId: this.categoryId,
      repositoryId: this.repositoryId
    });

    log.info(`escalated: "${title}" → discussion #${disc.number}`);
    return { discussionId: disc.id, categoryId: this.categoryId };
  }
}
