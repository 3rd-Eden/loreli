import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Workflow } from 'loreli/workflow';
import { logger } from 'loreli/log';

const __dirname = dirname(fileURLToPath(import.meta.url));
const log = logger('review');

/**
 * Path to the action prompt template. Used for cross-role rendering
 * when forwarding review feedback to the action agent.
 *
 * @type {string}
 */
const ACTION_TEMPLATE = join(__dirname, '..', '..', 'action', 'prompts', 'action.md');

/**
 * Review workflow for Loreli's orchestration pipeline.
 *
 * Manages reviewer agents — PR scanning, review dispatch, feedback
 * forwarding, merge landing, human gate, stalemate escalation, and
 * the signoff protocol.
 *
 * @extends Workflow
 */
export class ReviewWorkflow extends Workflow {
  /** @type {string} Agent role this workflow manages. */
  static role = 'reviewer';

  /** @type {string} Mustache template path for reviewer prompts. */
  static template = join(__dirname, '..', 'prompts', 'reviewer.md');

  /**
   * Tracked PRs undergoing review.
   * Keys are PR numbers, values are { agent, reviewer, rounds }.
   *
   * @type {Map<number, {agent: string, reviewer: string, rounds: number}>}
   */
  _watched = new Map();

  /**
   * Register reactor handlers for the orchestrator's tick loop.
   * Scan → Forward → Land runs sequentially on each tick.
   *
   * @returns {Record<string, function>} Handler map.
   */
  reactor() {
    const self = this;
    return {
      async scan(repo) { await self.scan(repo); },
      async forward(repo) { await self.forward(repo); },
      async land(repo) { await self.land(repo); }
    };
  }

  // ── Signoff Protocol ──────────────────────────────────

  /**
   * Post an approval comment using the hub's scoped identity.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {object} identity - Agent identity with name.
   * @param {string} role - Agent role for hub scoping.
   * @returns {Promise<void>}
   */
  async signoff(repo, number, identity, role) {
    const scoped = this.hub.as(identity, role);
    await scoped.comment(repo, number, `Approved by **${identity.name}**`);
  }

  // ── Scan ──────────────────────────────────────────────

  /**
   * Scan for new PRs created by action agents and dispatch
   * opposing-provider reviewers.
   *
   * Uses branch naming convention (`{agentName}/issue-{number}`)
   * to match PRs to agents. Auto-enlists opposing reviewer when
   * none is available.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{pr: number, reviewer: string}>>}
   */
  async scan(repo) {
    const dispatched = [];
    const prs = await this.hub.pulls(repo, { state: 'open' });
    const actions = [...this.orchestrator.agents.values()]
      .filter(function isAction(a) { return a.role === 'action'; });

    for (const pr of prs) {
      if (this._watched.has(pr.number)) continue;

      // Match PR branch to action agent by name prefix
      const agent = actions.find(function owns(a) {
        return pr.head.startsWith(a.identity.name + '/');
      });
      if (!agent) continue;

      // Find or enlist an opposing-provider reviewer
      const reviewers = [...this.orchestrator.agents.values()]
        .filter(function isReviewer(a) { return a.role === 'reviewer'; });

      let reviewer = this.pair(agent.identity, reviewers);
      if (!reviewer) {
        const opposing = this.orchestrator.identityRegistry.opposite(agent.identity);
        reviewer = await this.enlist(opposing.provider, 'reviewer');
      }

      // Fetch files for the review context
      const files = await this.hub.files(repo, pr.number);

      await this.dispatch(reviewer, {
        name: reviewer.identity.name,
        repo,
        faction: reviewer.identity.faction,
        provider: reviewer.identity.provider,
        model: reviewer.identity.model,
        labels: reviewer.identity.labels?.('reviewer'),
        pullRequest: {
          number: pr.number,
          title: pr.title,
          head: pr.head,
          base: pr.base,
          issue: pr.body,
          author: agent.identity.name,
          authorProvider: agent.identity.provider,
          files
        }
      });
      this.orchestrator.activity(reviewer.identity.name);

      this._watched.set(pr.number, {
        agent: agent.identity.name,
        reviewer: reviewer.identity.name,
        rounds: 0
      });

      dispatched.push({ pr: pr.number, reviewer: reviewer.identity.name });
      log.info(`scan: dispatched ${reviewer.identity.name} to review PR #${pr.number}`);
    }

    return dispatched;
  }

  // ── Forward ───────────────────────────────────────────

  /**
   * Poll for new reviews on tracked PRs. If REQUEST_CHANGES, relay
   * feedback to the action agent. Enforces maxRounds escalation.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{pr: number, action: string}>>}
   */
  async forward(repo) {
    if (!this._watched.size) return [];

    const maxRounds = this.orchestrator.cfg?.get?.('watch.maxRounds') ?? 10;
    const forwarded = [];

    for (const [prNum, tracking] of this._watched) {
      const reviews = await this.hub.reviews(repo, prNum);

      const latest = reviews
        .filter(function fromReviewer(r) { return r.author === tracking.reviewer || r.state === 'CHANGES_REQUESTED'; })
        .at(-1);

      if (!latest || latest.state === 'APPROVED') continue;
      if (latest.state !== 'CHANGES_REQUESTED') continue;

      tracking.rounds++;
      if (tracking.rounds > maxRounds) {
        log.warn(`forward: PR #${prNum} exceeded ${maxRounds} review rounds — escalating`);
        await this._escalate(repo, prNum, tracking);
        continue;
      }

      const agent = this.orchestrator.agents.get(tracking.agent);
      if (!agent) continue;

      const prompt = await this.renderFrom(ACTION_TEMPLATE, {
        name: agent.identity.name,
        repo,
        faction: agent.identity.faction,
        provider: agent.identity.provider,
        model: agent.identity.model,
        labels: agent.identity.labels?.('action'),
        reviewFeedback: {
          number: prNum,
          reviewer: tracking.reviewer,
          reviewerProvider: this.orchestrator.agents.get(tracking.reviewer)?.identity?.provider ?? 'unknown',
          comments: [{ body: latest.body }]
        }
      });

      await agent.send(prompt);
      this.orchestrator.activity(agent.identity.name);
      forwarded.push({ pr: prNum, action: tracking.agent });

      log.info(`forward: relayed feedback on PR #${prNum} to ${tracking.agent} (round ${tracking.rounds})`);
    }

    return forwarded;
  }

  // ── Land ──────────────────────────────────────────────

  /**
   * Detect approved reviews on tracked PRs. Requires cross-provider
   * approval. Auto-merges or triggers human gate.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{pr: number, merged: boolean, gated: boolean}>>}
   */
  async land(repo) {
    if (!this._watched.size) return [];

    const method = this.orchestrator.cfg?.get?.('merge.method') ?? 'squash';
    const gateMode = this.orchestrator.cfg?.get?.('merge.gate') ?? 'auto';
    const humanReviewers = this.orchestrator.cfg?.get?.('reviewers') ?? [];

    const landed = [];

    for (const [prNum, tracking] of this._watched) {
      const reviews = await this.hub.reviews(repo, prNum);
      const approval = reviews.find(function approved(r) {
        return r.state === 'APPROVED';
      });

      if (!approval) continue;

      // Verify cross-provider
      const agent = this.orchestrator.agents.get(tracking.agent);
      const reviewer = this.orchestrator.agents.get(tracking.reviewer);
      if (agent && reviewer && agent.identity.provider === reviewer.identity.provider) {
        log.warn(`land: PR #${prNum} approved by same-provider — not sufficient`);
        continue;
      }

      // Post audit trail comment before merging or gating — mandatory
      // so every merged PR has a Loreli-signed approval record.
      if (reviewer) {
        await this.signoff(repo, prNum, reviewer.identity, reviewer.role ?? 'reviewer');
      }

      if (gateMode === 'human' && humanReviewers.length) {
        await this.gate(repo, prNum);
        this._watched.delete(prNum);
        landed.push({ pr: prNum, merged: false, gated: true });
        log.info(`land: PR #${prNum} gated for human review`);
      } else {
        await this.hub.merge(repo, prNum, { method });
        this._watched.delete(prNum);
        landed.push({ pr: prNum, merged: true, gated: false });
        log.info(`land: PR #${prNum} merged via ${method}`);
      }
    }

    return landed;
  }

  // ── Gate ──────────────────────────────────────────────

  /**
   * Activate the human merge gate for a PR.
   *
   * Requests review from configured human reviewers, posts a summary
   * comment, and kills active agents to conserve resources.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} pr - Pull request number.
   * @returns {Promise<{gatedAt: string, reviewers: string[]}>}
   * @throws {Error} When no human reviewers are configured.
   */
  async gate(repo, pr) {
    log.info(`gating PR #${pr} on ${repo}`);
    const reviewers = this.orchestrator.cfg?.get?.('reviewers') ?? [];
    if (!reviewers.length) throw new Error('No reviewers configured for human gate');

    await this.hub.request(repo, pr, reviewers);
    await this.hub.assign(repo, pr, reviewers);

    // Post summary comment tagging reviewers
    const mentions = reviewers.map(function mention(r) { return `@${r}`; }).join(', ');
    const body = `**Human review required**\n\nAgent review is complete. ${mentions} — please review and merge when satisfied.`;

    // Use first reviewer agent's identity for the signature,
    // fall back to orchestrator's client identity
    const reviewerAgent = this.agents()[0];
    const signer = reviewerAgent?.identity ?? this.orchestrator.clientIdentity;
    if (!signer) throw new Error('gate() requires at least one reviewer agent or a client identity');
    const scoped = this.hub.as(signer, reviewerAgent?.role ?? 'reviewer');
    await scoped.comment(repo, pr, body);

    // Kill all active agents for this session
    const names = [...this.orchestrator.agents.keys()];
    for (const name of names) {
      await this.orchestrator.kill(name);
    }

    const gatedAt = new Date().toISOString();
    return { gatedAt, reviewers };
  }

  // ── Escalation ────────────────────────────────────────

  /**
   * Escalate a stalemate when maxRounds is exceeded.
   *
   * If human reviewers are configured, triggers the human gate.
   * Otherwise, creates a board draft describing the stalemate.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} prNum - Pull request number.
   * @param {object} tracking - Tracked PR state.
   * @returns {Promise<void>}
   */
  async _escalate(repo, prNum, tracking) {
    const humanReviewers = this.orchestrator.cfg?.get?.('reviewers') ?? [];

    if (humanReviewers.length) {
      await this.gate(repo, prNum);
      log.info(`escalate: PR #${prNum} handed to human reviewers after ${tracking.rounds} rounds`);
    } else {
      try {
        const board = await this.hub.board(repo, 'Loreli');
        const signer = this.orchestrator.agents.get(tracking.reviewer)?.identity ?? this.orchestrator.clientIdentity;
        if (signer) {
          await this.hub.as(signer, 'reviewer').draft(board.id, {
            title: `Stalemate: PR #${prNum}`,
            body: `Review cycle exceeded ${tracking.rounds} rounds between ${tracking.agent} and ${tracking.reviewer}. Needs re-scoping.`
          });
        }
      } catch (err) { log.warn(`escalate: board draft failed for PR #${prNum}: ${err.message}`); }

      try {
        await this.hub.label(repo, prNum, ['needs-attention']);
      } catch (err) { log.warn(`escalate: labeling failed for PR #${prNum}: ${err.message}`); }

      log.info(`escalate: PR #${prNum} labeled needs-attention after ${tracking.rounds} rounds`);
    }

    this._watched.delete(prNum);
  }
}
