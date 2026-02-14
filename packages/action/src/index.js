import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Workflow } from 'loreli/workflow';
import { output } from 'loreli/agent';
import { logger } from 'loreli/log';

const __dirname = dirname(fileURLToPath(import.meta.url));
const log = logger('action');

/**
 * One-shot relay timeout in milliseconds (15 minutes).
 *
 * @type {number}
 */
const ONE_SHOT_TIMEOUT = 15 * 60 * 1000;

/**
 * Action workflow for Loreli's orchestration pipeline.
 *
 * Manages action agents — issue claiming, work dispatch, one-shot
 * relay for non-interactive backends, and rework from human feedback.
 * Also owns the claim protocol (claim/claimant) that was previously
 * in the hub package.
 *
 * @extends Workflow
 */
export class ActionWorkflow extends Workflow {
  /** @type {string} Agent role this workflow manages. */
  static role = 'action';

  /** @type {string} Mustache template path for action prompts. */
  static template = join(__dirname, '..', 'prompts', 'action.md');

  /**
   * Register event listeners on the orchestrator.
   * Listens for `removed` events to release claimed issues.
   *
   * @returns {Record<string, function>} Event listener map.
   */
  events() {
    const self = this;
    return {
      /**
       * When an agent is removed, release any issues it had claimed.
       *
       * @param {object} event - The removed event.
       * @param {object} event.agent - The removed agent instance.
       */
      async removed({ agent }) {
        if (agent) await self.reassign(agent);
      }
    };
  }

  // ── Claim Protocol ────────────────────────────────────

  /**
   * Post a claim comment on an issue.
   *
   * First-comment-wins: the agent that posts "Claimed by **name**"
   * first is the assignee. Other agents skip already-claimed issues.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue number.
   * @param {object} identity - Agent identity with name.
   * @param {string} role - Agent role for hub scoping.
   * @returns {Promise<void>}
   */
  async claim(repo, number, identity, role) {
    const scoped = this.hub.as(identity, role);
    await scoped.comment(repo, number, `Claimed by **${identity.name}**`);
  }

  /**
   * Determine who claimed an issue by parsing claim comments.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} number - Issue number.
   * @returns {Promise<string|null>} Claim author username, or null.
   */
  async claimant(repo, number) {
    const allComments = await this.hub.comments(repo, number);
    const claimComment = allComments.find(function isClaim(c) {
      return c.body.includes('Claimed by');
    });
    return claimComment?.author ?? null;
  }

  // ── Reassign ─────────────────────────────────────────

  /**
   * Release all issues claimed by a dead/dying agent so they become
   * available for re-claim.
   *
   * Operates via GitHub: finds issues with this agent's claim,
   * removes labels, and posts a release comment.
   *
   * @param {object} agent - The agent being removed.
   * @returns {Promise<number>} Number of issues released.
   */
  async reassign(agent) {
    if (!this.hub) return 0;

    const repo = this.orchestrator.repo;
    if (!repo) return 0;

    let released = 0;
    try {
      const open = await this.hub.issues(repo, { state: 'open' });
      const agentLabels = agent.identity?.labels?.(agent.role) ?? [];
      const agentName = agent.identity?.name;

      for (const issue of open) {
        const claimer = await this.claimant(repo, issue.number);
        if (claimer !== agentName) continue;

        const scoped = this.hub.as(agent.identity, agent.role);
        try {
          await scoped.comment(repo, issue.number,
            `**Released** — agent \`${agentName}\` was terminated. This issue is available for re-claim.`
          );
        } catch (err) { log.warn(`reassign: release comment failed for issue #${issue.number}: ${err.message}`); }

        if (agentLabels.length) {
          try {
            const current = issue.labels ?? [];
            const remaining = current.filter(function keep(l) { return !agentLabels.includes(l); });
            if (remaining.length < current.length) {
              await this.hub.label(repo, issue.number, remaining);
            }
          } catch (err) { log.warn(`reassign: label removal failed for issue #${issue.number}: ${err.message}`); }
        }

        released++;
        log.info(`released issue #${issue.number} from ${agentName}`);
      }
    } catch (err) {
      log.warn(`reassign failed for ${agent.identity?.name}: ${err.message}`);
    }

    return released;
  }

  // ── Work ──────────────────────────────────────────────

  /**
   * Dispatch the work cycle to action agents.
   *
   * Fetches unclaimed issues, assigns them round-robin to action
   * agents, pairs each with an opposing-provider reviewer for
   * adversarial cross-model review, claims issues on GitHub, and
   * renders/sends the action prompt.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{issue: number, agent: string, reviewer: string|null}>>}
   * @throws {Error} When no action agents are available.
   */
  async work(repo) {
    log.info(`work cycle: ${repo}`);
    const actions = this.agents();

    if (!actions.length) throw new Error('No action agents available');

    const reviewers = [...this.orchestrator.agents.values()]
      .filter(function isReviewer(a) { return a.role === 'reviewer'; });

    // Fetch unclaimed issues
    const openIssues = await this.hub.issues(repo, { state: 'open' });
    const unclaimed = [];
    for (const issue of openIssues) {
      const claimer = await this.claimant(repo, issue.number);
      if (!claimer) unclaimed.push(issue);
    }

    const assignments = [];
    for (let i = 0; i < Math.min(unclaimed.length, actions.length); i++) {
      const issue = unclaimed[i];
      const agent = actions[i];

      // Cross-provider pairing: find a reviewer from the opposing provider,
      // auto-enlisting the opposing side when none is available
      let reviewer = this.pair(agent.identity, reviewers);
      if (!reviewer) {
        const opposing = this.orchestrator.identityRegistry.opposite(agent.identity);
        reviewer = await this.enlist(opposing.provider, 'reviewer');
        reviewers.push(reviewer);
      }

      const prompt = await this.render({
        name: agent.identity.name,
        repo,
        faction: agent.identity.faction,
        provider: agent.identity.provider,
        model: agent.identity.model,
        issue: `#${issue.number}: ${issue.title}\n\n${issue.body}`,
        labels: agent.identity.labels?.('action')
      });

      // Claim the issue on GitHub so other agents know it's taken
      await this.claim(repo, issue.number, agent.identity, agent.role);
      log.info(`${agent.identity.name} claimed #${issue.number}: ${issue.title}`);

      // Apply agent labels to the claimed issue
      if (agent.identity.labels) {
        try {
          await this.hub.label(repo, issue.number, agent.identity.labels(agent.role));
        } catch (err) { log.warn(`work: labeling failed for issue #${issue.number}: ${err.message}`); }
      }

      await agent.send(prompt);
      this.orchestrator.activity(agent.identity.name);

      // One-shot backends (e.g. Codex) run a command and exit. Their output
      // must be relayed to GitHub as a comment so the review cycle can proceed.
      if (agent.oneshot) {
        this.relay(agent, repo, issue.number);
      }

      assignments.push({
        issue: issue.number,
        agent: agent.identity.name,
        reviewer: reviewer?.identity?.name ?? null
      });
    }

    return assignments;
  }

  // ── Relay ─────────────────────────────────────────────

  /**
   * One-shot relay for a non-interactive agent.
   *
   * Polls until the agent process exits, captures output, strips ANSI,
   * and posts as a GitHub comment. Used for codex-style backends that
   * run a command and exit.
   *
   * @param {object} agent - The one-shot agent instance.
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} issueNumber - Issue number for posting results.
   * @returns {Promise<void>}
   */
  async relay(agent, repo, issueNumber) {
    log.info(`relay started for ${agent.identity.name} on #${issueNumber}`);
    const startTime = Date.now();
    const pollMs = 500;

    // Phase 1: Poll until agent process dies or timeout
    while (Date.now() - startTime < ONE_SHOT_TIMEOUT) {
      const alive = await agent.alive();
      if (!alive) break;
      await new Promise(function wait(r) { setTimeout(r, pollMs); });
    }

    // Phase 2: Capture and clean output (strip ANSI, truncate)
    let captured = '';
    try {
      captured = await agent.capture();
    } catch (err) { log.debug(`relay: capture failed for ${agent.identity?.name}: ${err.message}`); }

    const cleaned = output.clean(captured);

    const timedOut = Date.now() - startTime >= ONE_SHOT_TIMEOUT;
    const header = timedOut
      ? `**One-shot agent timed out** (${agent.identity.name})\n\nPartial output:`
      : `**One-shot agent completed** (${agent.identity.name})\n\nOutput:`;

    if (this.hub && repo && issueNumber) {
      try {
        await this.hub.as(agent.identity, agent.role ?? 'action')
          .comment(repo, issueNumber, `${header}\n\n\`\`\`\n${cleaned}\n\`\`\``);
      } catch (err) { log.warn(`relay: GitHub comment failed for ${agent.identity?.name} on #${issueNumber}: ${err.message}`); }
    }

    // Cleanup
    try {
      await agent.stop();
    } catch (err) { log.debug(`relay: stop failed for ${agent.identity?.name}: ${err.message}`); }

    this.orchestrator.agents.delete(agent.identity.name);
    this.orchestrator._lastActivity.delete(agent.identity.name);
  }

  // ── Rework ────────────────────────────────────────────

  /**
   * Handle human feedback on a gated PR by dispatching to an
   * existing action agent or spawning a fresh one.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} pr - Pull request number.
   * @param {Array<{author: string, body: string}>} feedback - Human comments.
   * @returns {Promise<{reworkAgent: string, gatedAt: string}>}
   */
  async rework(repo, pr, feedback) {
    log.info(`rework PR #${pr} on ${repo} with ${feedback.length} feedback items`);

    const cfg = this.orchestrator.cfg;
    const reviewers = cfg?.get?.('reviewers') ?? [];

    // Try existing action agent first
    let agent = this.agents()[0];

    // If no agents exist (gate killed them all), spawn a fresh one
    if (!agent) {
      log.info('no agents available for rework — spawning fresh action agent');

      await this.orchestrator.backendRegistry.discover();
      const provider = this.orchestrator.backendRegistry.providers()[0] ?? 'anthropic';

      agent = await this.enlist(provider, 'action', {
        theme: cfg?.get?.('theme'),
        model: cfg?.get?.('model'),
        config: cfg
      });
    }

    // Build a prompt with the human feedback and dispatch
    await this.dispatch(agent, {
      name: agent.identity.name,
      repo,
      faction: agent.identity.faction,
      provider: agent.identity.provider,
      model: agent.identity.model,
      labels: agent.identity.labels?.('action'),
      humanGate: {
        feedback: feedback.map(function mapFeedback(f) {
          return { author: f.author, body: f.body };
        }),
        reviewer: reviewers[0] ?? 'reviewer'
      }
    });
    this.orchestrator.activity(agent.identity.name);

    // Re-request review after rework
    const gatedAt = new Date().toISOString();
    if (reviewers.length) {
      await this.hub.request(repo, pr, reviewers);
      await this.hub.assign(repo, pr, reviewers);
    }

    log.info(`rework agent: ${agent.identity.name}`);
    return { reworkAgent: agent.identity.name, gatedAt };
  }
}
