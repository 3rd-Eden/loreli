import { Role } from '../../../agent/src/index.js';
import { logger } from '../../../log/src/index.js';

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
      const { repo, objective } = args;

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      log.info(`start_planning: ${repo} — ${objective}`);

      // Delegate to orchestrator which handles board creation, prompt building, and dispatch
      const result = await ctx.orchestrator.plan(repo, objective);

      // Persist boardId in context for downstream tools (escalate, etc.)
      ctx.boardId = result.boardId;

      return {
        content: [{
          type: 'text',
          text: [
            `Planning initiated for ${repo}`,
            `Objective: ${objective}`,
            `Board: ${result.boardId}`,
            `Planners dispatched: ${result.planners.join(', ')}`
          ].join('\n')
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
      const { repo } = args;

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      log.info(`start_work: ${repo}`);

      // Delegate to orchestrator which handles claim, label, prompt, dispatch
      const assignments = await ctx.orchestrator.work(repo);

      // Start stall detection monitor
      ctx.orchestrator.monitor();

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
      const { title, body, repo } = args;

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      // Get or create the board
      let boardId = ctx.boardId;
      if (!boardId) {
        const board = await ctx.hub.board(repo, 'Loreli');
        boardId = board.id;
        ctx.boardId = boardId;
      }

      // Create a draft on the project board
      const draft = await ctx.hub.draft(boardId, { title, body });

      return {
        content: [{
          type: 'text',
          text: `Escalated: "${title}" added to the Loreli project board.\nDraft ID: ${draft.id}`
        }]
      };
    }
  }
};
