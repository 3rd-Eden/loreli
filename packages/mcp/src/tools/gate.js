import { logger } from 'loreli/log';
import { check } from 'loreli/config';

const log = logger('gate');

/**
 * Human merge gate tools.
 *
 * `gate` hands off a PR to human reviewers after agent approval.
 * `watch` checks for new human feedback using timestamp filtering.
 */
export default {
  gate: {
    title: 'Gate',
    description: 'Hand off a PR to human reviewers. Requests review, assigns users, posts a summary comment tagging reviewers. Only meaningful when merge.gate is "human".',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository (owner/name).' },
        pr: { type: 'number', description: 'Pull request number.' }
      },
      required: ['repo', 'pr']
    },
    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Gate result with reviewer list.
     */
    async exec(args, ctx) {
      check.repo(args.repo);
      check.positive(args.pr, 'PR number');
      const { repo, pr } = args;
      const reviewers = ctx.config?.get?.('reviewers') ?? [];

      if (!reviewers.length) {
        return {
          content: [{
            type: 'text',
            text: `No reviewers configured — merge.gate is "auto". PR #${pr} can be merged directly.`
          }]
        };
      }

      log.info(`gating PR #${pr} for human review: ${reviewers.join(', ')}`);

      // Delegate to review workflow which handles request, assign, comment, and agent cleanup
      const result = await ctx.review.gate(repo, pr);

      // Persist gate state for watch polling
      if (ctx.sessionId && ctx.storage) {
        try {
          const agents = ctx.storage.agents ? await ctx.storage.agents(ctx.sessionId) : [];
          for (const name of agents) {
            const data = await ctx.storage.load(ctx.sessionId, name);
            if (data) {
              data.state = 'awaiting_human';
              data.reviewers = result.reviewers;
              data.gatedAt = result.gatedAt;
              await ctx.storage.save(ctx.sessionId, name, data);
            }
          }
        } catch { /* best-effort persistence */ }
      }

      return {
        content: [{
          type: 'text',
          text: [
            `PR #${pr} gated for human review`,
            `Reviewers: ${result.reviewers.join(', ')}`,
            `Gated at: ${result.gatedAt}`,
            'All active agents have been shut down.'
          ].join('\n')
        }]
      };
    }
  },

  watch: {
    title: 'Watch',
    description: 'Check a gated PR for new human feedback. Returns comments posted after the gate timestamp, filtering out known agent comments.',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository (owner/name).' },
        pr: { type: 'number', description: 'Pull request number.' },
        since: { type: 'string', description: 'ISO timestamp to filter comments after (gatedAt).' }
      },
      required: ['repo', 'pr', 'since']
    },
    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Watch result with status and optional feedback.
     */
    async exec(args, ctx) {
      check.repo(args.repo);
      check.positive(args.pr, 'PR number');
      const { repo, pr, since } = args;

      // Inline: pending() was a 3-line hub method — timestamp filter on comments()
      const allComments = await ctx.hub.comments(repo, pr);
      const comments = allComments.filter(function afterGate(c) { return c.created > since; });

      // Filter out comments that carry an agent signature in the body.
      // All agent comments are posted via hub.as(identity, role).comment()
      // which appends a signature table containing "| Agent | {name} |".
      // We cannot filter by c.author because all agents share the same
      // GitHub token and therefore the same GitHub login.
      const agentNames = (ctx.identityRegistry?.active?.() ?? []).map(function name(a) {
        return a.name;
      });

      const human = comments.filter(function notAgent(c) {
        return !agentNames.some(function signed(name) {
          return c.body?.includes(`| Agent | ${name} |`);
        });
      });

      if (!human.length) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({ status: 'waiting', pr, checked: new Date().toISOString() })
          }]
        };
      }

      // Human feedback found — trigger rework via action workflow
      if (ctx.action) {
        try {
          await ctx.action.rework(repo, pr, human);
        } catch { /* rework is best-effort; we still return the feedback */ }
      }

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            status: 'feedback',
            pr,
            comments: human.map(function format(c) {
              return { author: c.author, body: c.body, created: c.created };
            })
          })
        }]
      };
    }
  }
};
