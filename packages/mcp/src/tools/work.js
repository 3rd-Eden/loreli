import { logger } from 'loreli/log';
import { select } from './repo.js';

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
      required: ['objective']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Planning initiation result.
     */
    async exec(args, ctx) {
      const repo = select(args.repo, ctx);
      const objective = args.objective;
      if (!repo) {
        return {
          content: [{ type: 'text', text: 'No repository configured. Pass --repo, run start, set LORELI_REPO, or set repo in loreli.yml.' }],
          isError: true
        };
      }

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run start first to initialize the hub.' }], isError: true };
      }

      log.info(`start_planning: ${repo} — ${objective}`);

      // Delegate to planner workflow which handles category discovery, prompt building, and dispatch
      const result = await ctx.planner.plan(repo, objective);

      // Persist categoryId in context for downstream tools (escalate, etc.)
      ctx.categoryId = result.categoryId;

      // Start the reactor loop so planner handlers (review, revise, promote)
      // run automatically. Without this, discussions sit unreviewed forever.
      ctx.orchestrator.watch(repo);
      ctx.orchestrator.monitor();

      return {
        content: [{
          type: 'text',
          text: [
            `Planning initiated for ${repo}`,
            `Objective: ${objective}`,
            `Category: Loreli (${result.categoryId})`,
            `Planners dispatched: ${result.planners.join(', ')}`,
            'Plan review and promotion will run automatically via the reactor tick pipeline.'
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
      }
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Work cycle initiation result.
     */
    async exec(args, ctx) {
      const repo = select(args.repo, ctx);
      if (!repo) {
        return {
          content: [{ type: 'text', text: 'No repository configured. Pass --repo, run start, set LORELI_REPO, or set repo in loreli.yml.' }],
          isError: true
        };
      }

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Run start first to initialize the hub.' }], isError: true };
      }

      const actionAgents = ctx.action.agents?.() ?? [];
      if (!actionAgents.length) {
        throw new Error('No action agents available. Add an agent first.');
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

  // propose and escalate have been consolidated into the `plan` agent tool
  // in packages/mcp/src/tools/github.js — see plan action=create and action=escalate
};
