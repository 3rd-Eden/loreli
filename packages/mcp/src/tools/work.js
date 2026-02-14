import { logger } from 'loreli/log';
import { check } from 'loreli/config';

const log = logger('work');

/**
 * Work orchestration tools.
 *
 * These tools drive the plan-action-review loop by delegating to
 * autonomous agents. Agents have their own GitHub access and interact
 * with the repo directly; the orchestrator monitors via GitHub activity
 * and tmux capture.
 */
export default {
  start_planning: {
    title: 'Start Planning',
    description: 'Activate planner agent(s) to analyze the repository and create draft work items on the GitHub project board.',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository (owner/name).' },
        objective: { type: 'string', description: 'What should the planner analyze and plan for?' }
      },
      required: ['repo', 'objective']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Planning initiation result.
     */
    async exec(args, ctx) {
      check.repo(args.repo);
      const { repo, objective } = args;

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      log.info(`start_planning: ${repo} — ${objective}`);

      // Delegate to planner workflow which handles board creation, prompt building, and dispatch
      const result = await ctx.planner.plan(repo, objective);

      // Persist boardId in context for downstream tools (escalate, etc.)
      ctx.boardId = result.boardId;

      // If a reviewer agent exists, dispatch adversarial plan review.
      // Review is optional but errors should be surfaced, not swallowed.
      let review = null;
      let reviewWarning = null;
      try {
        review = await ctx.planner.review(repo, result.boardId);
      } catch (err) {
        log.warn(`plan review failed: ${err.message}`);
        reviewWarning = `Plan review skipped: ${err.message}`;
      }

      return {
        content: [{
          type: 'text',
          text: [
            `Planning initiated for ${repo}`,
            `Objective: ${objective}`,
            `Board: ${result.boardId}`,
            `Planners dispatched: ${result.planners.join(', ')}`,
            review?.reviewer ? `Plan reviewer: ${review.reviewer} (${review.drafts} drafts)` : '',
            reviewWarning ? `⚠ ${reviewWarning}` : ''
          ].filter(Boolean).join('\n')
        }]
      };
    }
  },

  start_work: {
    title: 'Start Work',
    description: 'Begin the action/review cycle. Action agents claim issues, do work, and create PRs. Review agents are auto-assigned based on yin/yang pairing.',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository (owner/name).' }
      },
      required: ['repo']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Work cycle initiation result.
     */
    async exec(args, ctx) {
      check.repo(args.repo);
      const { repo } = args;

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      log.info(`start_work: ${repo}`);

      // Delegate to action workflow which handles claim, label, prompt, dispatch
      const assignments = await ctx.action.work(repo);

      // Start stall detection monitor and the PR lifecycle reactor
      ctx.orchestrator.monitor();
      ctx.orchestrator.watch(repo);

      return {
        content: [{
          type: 'text',
          text: [
            `Work cycle started for ${repo}`,
            `Assigned: ${assignments.length}`,
            '',
            ...assignments.map(function format(a) {
              return `#${a.issue} -> ${a.agent} (reviewer: ${a.reviewer ?? 'none'})`;
            })
          ].join('\n')
        }]
      };
    }
  },

  escalate: {
    title: 'Escalate',
    description: 'Signal a concern or feature idea to the planner queue for future planning. Creates a draft on the project board.',
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Brief title for the escalation.' },
        body: { type: 'string', description: 'Detailed description of the concern.' },
        repo: { type: 'string', description: 'Target repository (owner/name).' }
      },
      required: ['title', 'body', 'repo']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Escalation result.
     */
    async exec(args, ctx) {
      check.repo(args.repo);
      const { title, body, repo } = args;

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      if (!ctx.planner) {
        return { content: [{ type: 'text', text: 'Planner workflow not initialized. Run bootstrap first.' }], isError: true };
      }

      try {
        const result = await ctx.planner.escalate(repo, title, body, ctx.clientIdentity);

        return {
          content: [{
            type: 'text',
            text: `Escalated: "${title}" added to the Loreli project board.\nDraft ID: ${result.draftId}`
          }]
        };
      } catch (err) {
        return {
          content: [{ type: 'text', text: `Cannot escalate: ${err.message}` }],
          isError: true
        };
      }
    }
  }
};
