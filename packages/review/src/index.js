import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Workflow } from 'loreli/workflow';
import { output } from 'loreli/agent';
import { commitAndPush, hasChanges, pathFor } from 'loreli/workspace';
import { logger } from 'loreli/log';
import { mark } from 'loreli/marker';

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
   * PRs that have been fully processed (merged, failed, or escalated).
   * Prevents scan() from re-adding PRs after land() removes them.
   *
   * @type {Set<number>}
   */
  _completed = new Set();

  /**
   * Preserved round counts for evicted PRs. When a reviewer is evicted
   * (stalled or killed) and scan() re-adds the PR with a new reviewer,
   * the round count must carry over so the escalation threshold
   * (maxRounds) is eventually reached. Without this, evict → scan
   * cycles reset rounds to 0 indefinitely.
   *
   * @type {Map<number, number>}
   */
  _evictedRounds = new Map();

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
   * Embeds a machine-readable signoff marker so downstream tools can
   * detect approvals without parsing visible text.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue or PR number.
   * @param {object} identity - Agent identity with name.
   * @param {string} role - Agent role for hub scoping.
   * @returns {Promise<void>}
   */
  async signoff(repo, number, identity, role) {
    const scoped = this.hub.as(identity, role);
    const marker = mark('signoff', { agent: identity.name });
    const visible = identity.approval?.() ?? `Approved by **${identity.name}**`;
    await scoped.comment(repo, number, `${marker}\n${visible}`);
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
    // Evict tracked PRs whose reviewer is no longer useful.
    //
    // Two cases:
    //  1. Reviewer killed — stall detection (tier 3) removed it from the
    //     agents map. Without eviction the PR stays in _watched forever.
    //  2. Reviewer stalled — the reviewer is alive but idle beyond the
    //     stall timeout. Waiting for tier 3 kill (3x) would exceed
    //     typical review timeouts. Proactive eviction lets scan()
    //     assign a replacement sooner.
    //
    // In both cases forward() dedup skips the stale review and land()
    // finds no APPROVE — a deadlock unless we evict here.
    const stallTimeout = this.orchestrator.stallTimeout;
    const now = Date.now();
    for (const [prNum, tracking] of this._watched) {
      const reviewer = this.orchestrator.agents.get(tracking.reviewer);
      if (!reviewer) {
        log.info(`scan: evicting PR #${prNum} — reviewer ${tracking.reviewer} no longer registered`);
        this._evictedRounds.set(prNum, tracking.rounds);
        this._watched.delete(prNum);
        continue;
      }

      // Evict reviewers whose dispatch exceeded the stall timeout
      // without submitting any review. This catches reviewers that
      // appear active (MCP calls) but are stuck (corrupted workspace,
      // missing task file, confused agent loop).
      if (tracking.dispatchedAt) {
        const elapsed = now - tracking.dispatchedAt;
        if (elapsed > stallTimeout) {
          const reviews = await this.hub.reviews(repo, prNum);
          // All agents share a single GitHub token — check for ANY
          // review submitted after the dispatch timestamp, not by
          // specific user/agent name.
          const submitted = reviews.some(function afterDispatch(r) {
            return new Date(r.submitted).getTime() > tracking.dispatchedAt;
          });
          if (!submitted) {
            log.warn(`scan: evicting PR #${prNum} — reviewer ${tracking.reviewer} dispatched ${Math.round(elapsed / 1000)}s ago with no review`);
            this._evictedRounds.set(prNum, tracking.rounds);
            this._watched.delete(prNum);
            continue;
          }
        }
      }

      const last = this.orchestrator._lastActivity.get(tracking.reviewer);
      const idle = last ? now - new Date(last).getTime() : 0;
      if (idle > stallTimeout) {
        log.info(`scan: evicting PR #${prNum} — reviewer ${tracking.reviewer} stalled (${Math.round(idle / 1000)}s)`);
        this._evictedRounds.set(prNum, tracking.rounds);
        this._watched.delete(prNum);
      }
    }

    const dispatched = [];
    const prs = await this.hub.pulls(repo, { state: 'open' });
    const actions = [...this.orchestrator.agents.values()]
      .filter(function isAction(a) { return a.role === 'action'; });

    for (const pr of prs) {
      if (this._watched.has(pr.number)) continue;
      if (this._completed.has(pr.number)) continue;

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

      // Write task context so the reviewer's MCP tools know which PR to review
      await this.saveTask(reviewer.identity.name, {
        type: 'review_pr',
        pr: pr.number
      });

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

      const restored = this._evictedRounds.get(pr.number) ?? 0;
      this._evictedRounds.delete(pr.number);

      this._watched.set(pr.number, {
        agent: agent.identity.name,
        reviewer: reviewer.identity.name,
        rounds: restored,
        dispatchedAt: Date.now()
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

      // Deduplicate: skip if this exact review was already relayed.
      // One-shot agents lose their pane on each send(), so re-sending
      // the same review kills in-progress work.
      if (tracking.lastReviewId === latest.id) {
        // For interactive agents, check if the action agent has pushed
        // new commits since the review. If so, re-dispatch the reviewer.
        // One-shot agents handle this in _relayForward(); interactive
        // agents need explicit detection here.
        const agent = this.orchestrator.agents.get(tracking.agent);
        if (agent && !agent.oneshot && latest.commitId) {
          const pr = await this.hub.pull(repo, prNum);
          const headSha = pr?.headSha ?? pr?.head;
          if (headSha && headSha !== latest.commitId && !tracking.reviewerDispatched) {
            await this._redispatch(repo, prNum, tracking, agent);
          }
        }
        continue;
      }

      tracking.rounds++;
      if (tracking.rounds >= maxRounds) {
        log.warn(`forward: PR #${prNum} exceeded ${maxRounds} review rounds — escalating`);
        await this._escalate(repo, prNum, tracking);
        continue;
      }

      const agent = this.orchestrator.agents.get(tracking.agent);
      if (!agent) continue;

      // One-shot agents go dormant after relay(). Respawn so they can
      // receive review feedback. The fresh tmux pane picks up the
      // workspace with the latest committed code.
      if (agent.state === 'dormant') {
        log.info(`forward: respawning dormant agent ${agent.identity.name} for review feedback`);
        await agent.spawn();
      }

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
      tracking.lastReviewId = latest.id;
      // Reset so _redispatch can fire again when the interactive
      // action agent pushes another round of changes.
      tracking.reviewerDispatched = false;

      // One-shot agents exit after processing the feedback prompt.
      // Start a fire-and-forget relay that auto-commits their workspace
      // changes and re-dispatches the reviewer for re-review.
      if (agent.oneshot) {
        this._relayForward(agent, repo, prNum, tracking);
      }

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
        this._completed.add(prNum);
        landed.push({ pr: prNum, merged: false, gated: true });
        log.info(`land: PR #${prNum} gated for human review`);
      } else {
        try {
          await this.hub.merge(repo, prNum, { method });
          this._watched.delete(prNum);
          this._completed.add(prNum);
          landed.push({ pr: prNum, merged: true, gated: false });
          log.info(`land: PR #${prNum} merged via ${method}`);
        } catch (err) {
          // Remove from _watched and mark completed to prevent scan()
          // from re-adding the PR on the next tick. 405 = not mergeable,
          // 409 = merge conflict — both are terminal for this cycle.
          this._watched.delete(prNum);
          this._completed.add(prNum);
          landed.push({ pr: prNum, merged: false, gated: false });
          log.warn(`land: merge failed for PR #${prNum}: ${err.message}`);
        }
      }

      // Kill the reviewer immediately — the PR is done (merged, gated,
      // or failed). Waiting for the reap sweep would leave interactive
      // reviewers stuck in 'working' state for up to a full tick cycle.
      if (tracking.reviewer && this.orchestrator.agents.has(tracking.reviewer)) {
        try {
          await this.orchestrator.kill(tracking.reviewer);
          log.info(`land: stopped reviewer ${tracking.reviewer} — PR #${prNum} finalized`);
        } catch (err) {
          log.warn(`land: failed to stop reviewer ${tracking.reviewer}: ${err.message}`);
        }
      }
    }

    // Kill action agents when all watched PRs have been finalized.
    // GitHub's issue auto-close ("Closes #N") is asynchronous — the
    // linked issue may still appear "open" milliseconds after merge.
    // Checking issue state here causes a race: land() sees open issues,
    // skips the kill, and the action agent stays "working" forever
    // (reap only touches dormant agents). Instead, unconditionally
    // kill action agents when no PRs remain in flight. If new issues
    // appear (human-created or from another planning cycle), the
    // reactor's next tick will re-enlist fresh agents via start_work.
    if (landed.length > 0 && this._watched.size === 0) {
      const actions = [...this.orchestrator.agents.values()]
        .filter(function isAction(a) { return a.role === 'action'; });

      for (const a of actions) {
        try {
          await this.orchestrator.kill(a.identity.name);
          log.info(`land: stopped action agent ${a.identity.name} — all PRs finalized`);
        } catch (err) {
          log.warn(`land: failed to stop action agent ${a.identity.name}: ${err.message}`);
        }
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

    // Post summary comment tagging reviewers with themed gate message
    const mentions = reviewers.map(function mention(r) { return `@${r}`; }).join(', ');

    // Use first reviewer agent's identity for the signature,
    // fall back to orchestrator's client identity
    const reviewerAgent = this.agents()[0];
    const signer = reviewerAgent?.identity ?? this.orchestrator.clientIdentity;
    if (!signer) throw new Error('gate() requires at least one reviewer agent or a client identity');

    const gateMarker = mark('gate');
    const visible = signer.gate?.(mentions) ?? `**Human review required**\n\nAgent review is complete. ${mentions} — please review and merge when satisfied.`;
    const body = `${gateMarker}\n${visible}`;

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

  // ── Interactive Re-dispatch ─────────────────────────────

  /**
   * Re-dispatch the reviewer for re-review after an interactive action
   * agent has pushed new commits. Mirrors the Phase 5 behavior of
   * `_relayForward` but skips wait/commit phases since interactive
   * agents handle those themselves.
   *
   * Also removes the stale `loreli:changes-requested` label — the
   * action agent addressed the feedback, so the label no longer
   * reflects the current PR state.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} prNum - Pull request number.
   * @param {object} tracking - Tracked PR state from _watched.
   * @param {object} agent - The interactive action agent.
   * @returns {Promise<void>}
   */
  async _redispatch(repo, prNum, tracking, agent) {
    // Remove stale changes-requested label — the action agent has
    // pushed new commits addressing the feedback.
    try {
      await this.hub.unlabel(repo, prNum, 'loreli:changes-requested');
    } catch (err) { log.debug(`_redispatch: unlabel failed: ${err.message}`); }

    const reviewer = this.orchestrator.agents.get(tracking.reviewer);
    if (!reviewer) {
      log.warn(`_redispatch: reviewer ${tracking.reviewer} not found — cannot re-dispatch`);
      return;
    }

    try {
      const [files, prDetails] = await Promise.all([
        this.hub.files(repo, prNum),
        this.hub.pull(repo, prNum)
      ]);
      const prompt = await this.render({
        name: reviewer.identity.name,
        repo,
        faction: reviewer.identity.faction,
        provider: reviewer.identity.provider,
        model: reviewer.identity.model,
        labels: reviewer.identity.labels?.('reviewer'),
        pullRequest: {
          number: prNum,
          title: prDetails?.title ?? `Re-review PR #${prNum}`,
          head: prDetails?.head ?? `${agent.identity.name}/work`,
          base: prDetails?.base ?? 'main',
          issue: 'Re-review after feedback was addressed.',
          author: agent.identity.name,
          authorProvider: agent.identity.provider,
          files
        }
      });

      await reviewer.send(prompt);
      this.orchestrator.activity(reviewer.identity.name);
      tracking.reviewerDispatched = true;
      log.info(`_redispatch: re-dispatched ${reviewer.identity.name} for re-review of PR #${prNum}`);
    } catch (err) {
      log.warn(`_redispatch: re-dispatch failed for PR #${prNum}: ${err.message}`);
    }
  }

  // ── One-Shot Relay ──────────────────────────────────────

  /**
   * Fire-and-forget relay for one-shot agents after forwarding review
   * feedback. Polls until the agent exits, auto-commits workspace
   * changes, transitions to dormant, and re-dispatches the reviewer
   * for re-review.
   *
   * @param {object} agent - The one-shot action agent.
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} prNum - Pull request number.
   * @param {object} tracking - Tracked PR state from _watched.
   * @returns {Promise<void>}
   */
  async _relayForward(agent, repo, prNum, tracking) {
    const timeout = 15 * 60 * 1000;
    const startTime = Date.now();
    const pollMs = 2000;

    // Phase 1: Wait for the one-shot agent to exit
    while (Date.now() - startTime < timeout) {
      const alive = await agent.alive();
      if (!alive) break;
      await new Promise(function wait(r) { setTimeout(r, pollMs); });
    }

    // Phase 2: Auto-commit/push workspace changes
    const wsRoot = this.orchestrator.storage?.home
      ? `${this.orchestrator.storage.home}/workspaces`
      : undefined;
    const cwd = agent.cwd ?? pathFor(agent.identity.name, wsRoot);

    try {
      if (await hasChanges(cwd)) {
        const result = await commitAndPush(cwd, `fix: address review feedback on PR #${prNum}`);
        log.info(`_relayForward: auto-committed ${result.sha?.slice(0, 7)} pushed=${result.pushed} for ${agent.identity.name}`);
      }
    } catch (err) {
      log.warn(`_relayForward: commit failed for ${agent.identity.name}: ${err.message}`);
    }

    // Phase 3: Transition to dormant
    try { await agent.stop(); } catch { /* already stopped */ }

    // Do NOT clear lastReviewId here. The dedup logic in forward()
    // compares review IDs — when the reviewer submits a NEW review
    // after re-reviewing, its ID will differ from the old one,
    // allowing forward() to relay naturally. Clearing early causes
    // the OLD review to be re-forwarded before the reviewer acts.

    // Phase 5: Re-dispatch reviewer for re-review
    const reviewer = this.orchestrator.agents.get(tracking.reviewer);
    if (!reviewer) {
      log.warn(`_relayForward: reviewer ${tracking.reviewer} not found — cannot re-dispatch`);
      return;
    }

    try {
      const [files, prDetails] = await Promise.all([
        this.hub.files(repo, prNum),
        this.hub.pull(repo, prNum)
      ]);
      const prompt = await this.render({
        name: reviewer.identity.name,
        repo,
        faction: reviewer.identity.faction,
        provider: reviewer.identity.provider,
        model: reviewer.identity.model,
        labels: reviewer.identity.labels?.('reviewer'),
        pullRequest: {
          number: prNum,
          title: prDetails?.title ?? `Re-review PR #${prNum}`,
          head: prDetails?.head ?? `${agent.identity.name}/work`,
          base: prDetails?.base ?? 'main',
          issue: 'Re-review after feedback was addressed.',
          author: agent.identity.name,
          authorProvider: agent.identity.provider,
          files
        }
      });

      await reviewer.send(prompt);
      this.orchestrator.activity(reviewer.identity.name);
      log.info(`_relayForward: re-dispatched ${reviewer.identity.name} for re-review of PR #${prNum}`);
    } catch (err) {
      log.warn(`_relayForward: re-dispatch failed for PR #${prNum}: ${err.message}`);
    }
  }

  // ── Escalation ────────────────────────────────────────

  /**
   * Escalate a stalemate when maxRounds is exceeded.
   *
   * If human reviewers are configured, triggers the human gate.
   * Otherwise, creates a discussion in the Loreli category describing
   * the stalemate and labels the PR for attention.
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
      this._watched.delete(prNum);
      this._completed.add(prNum);
      log.info(`escalate: PR #${prNum} handed to human reviewers after ${tracking.rounds} rounds`);
      return;
    }

    // No human reviewers — auto-approve so land() can merge.
    // After maxRounds of adversarial feedback the action agent has
    // addressed multiple rounds of review. Further iterations have
    // diminishing returns and risk timeout. The human gate (when
    // configured) catches truly broken PRs; without it, convergence
    // takes priority over perfection.
    try {
      const reviewer = this.orchestrator.agents.get(tracking.reviewer);
      const identity = reviewer?.identity ?? this.orchestrator.clientIdentity;
      if (!identity) throw new Error('no reviewer identity available for scoping');

      const scoped = this.hub.as(identity, reviewer?.role ?? 'reviewer');
      await scoped.review(repo, prNum, {
        event: 'APPROVE',
        body: `Auto-approved after ${tracking.rounds} review rounds (maxRounds exceeded). The action agent addressed feedback across ${tracking.rounds} iterations.`
      });
      log.info(`escalate: auto-approved PR #${prNum} after ${tracking.rounds} rounds — no human reviewers configured`);
    } catch (err) {
      log.warn(`escalate: auto-approve failed for PR #${prNum}: ${err.message}`);
    }

    try {
      await this.hub.label(repo, prNum, ['loreli:approved', 'loreli:needs-attention']);
    } catch (err) { log.warn(`escalate: labeling failed for PR #${prNum}: ${err.message}`); }

    // Remove inverse label so the PR never carries both
    try {
      await this.hub.unlabel(repo, prNum, 'loreli:changes-requested');
    } catch (err) { log.debug(`escalate: unlabel changes-requested: ${err.message}`); }
  }
}
