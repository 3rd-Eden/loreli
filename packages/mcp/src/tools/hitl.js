import { logger } from 'loreli/log';
import { check } from 'loreli/config';
import { has } from 'loreli/marker';

const log = logger('hitl');

/**
 * Human In The Loop (HITL) tools.
 *
 * `hitl` hands off a PR to human reviewers after agent approval.
 * `watch` checks for new human feedback using timestamp filtering.
 */
export default {
  hitl: {
    title: 'HITL',
    description: 'Hand off a PR to human reviewers. Requests review, assigns users, posts a summary comment tagging reviewers. Only meaningful when merge.hitl is true.',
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
     * @returns {Promise<object>} HITL result with reviewer list.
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
            text: `No reviewers configured — merge.hitl is false. PR #${pr} can be merged directly.`
          }]
        };
      }

      log.info(`hitl PR #${pr} for human review: ${reviewers.join(', ')}`);

      // Delegate to review workflow which handles request, assign, comment, and agent cleanup
      const result = await ctx.review.hitl(repo, pr);

      // Persist HITL state for watch polling
      if (ctx.sessionId && ctx.storage) {
        try {
          const agents = ctx.storage.agents ? await ctx.storage.agents(ctx.sessionId) : [];
          for (const name of agents) {
            const data = await ctx.storage.load(ctx.sessionId, name);
            if (data) {
              data.state = 'awaiting_hitl';
              data.reviewers = result.reviewers;
              data.hitlAt = result.hitlAt;
              await ctx.storage.save(ctx.sessionId, name, data);
            }
          }
        } catch { /* best-effort persistence */ }
      }

      return {
        content: [{
          type: 'text',
          text: [
            `PR #${pr} handed to Human In The Loop`,
            `Reviewers: ${result.reviewers.join(', ')}`,
            `HITL at: ${result.hitlAt}`,
            'All active agents have been shut down.'
          ].join('\n')
        }]
      };
    }
  },

  watch: {
    title: 'Watch',
    description: 'Check an HITL PR for new human feedback. Returns comments posted after the HITL timestamp, filtering out known agent comments.',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository (owner/name).' },
        pr: { type: 'number', description: 'Pull request number.' },
        since: { type: 'string', description: 'ISO timestamp to filter comments after (hitlAt).' }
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
      const comments = allComments.filter(function afterHitl(c) { return c.created > since; });

      // Filter out comments that carry a loreli:agent marker in the body.
      // All agent comments are posted via hub.as(identity, role).comment()
      // which injects a machine-readable marker. We use the marker instead
      // of parsing the visible signature table — this catches comments from
      // released agents too, not just those in the active registry.
      const human = comments.filter(function notAgent(c) {
        return !has(c.body, 'agent');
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
