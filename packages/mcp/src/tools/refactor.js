import { context } from './agent-context.js';
import { logger } from 'loreli/log';

const log = logger('refactor-tool');

/**
 * Valid observation categories.
 *
 * @type {Set<string>}
 */
const KINDS = new Set(['bug', 'refactor', 'smell', 'debt']);

/**
 * Valid impact levels.
 *
 * @type {Set<string>}
 */
const IMPACTS = new Set(['low', 'medium', 'high']);

/**
 * Validates file path entries against the allowed formats:
 * plain path or path with GitHub-style line range hint.
 *
 * @type {RegExp}
 */
const FILE_PATTERN = /^[^\s#]+(?:#R\d+-R\d+)?$/;

/**
 * Check whether a normalized title appears in an existing item's title.
 *
 * @param {string} needle - Normalized title to search for.
 * @param {string} haystack - Item title to compare against.
 * @returns {boolean} True when considered a match.
 */
function titleMatch(needle, haystack) {
  return haystack.toLowerCase().includes(needle);
}

/**
 * Build a structured discussion body from the refactor observation.
 *
 * @param {object} agent - Resolved agent context.
 * @param {object} args - Tool arguments.
 * @returns {string} Formatted Markdown body.
 */
function body(agent, args) {
  const lines = [
    `## ${args.kind}: ${args.title}`,
    '',
    args.description,
    '',
    `**Kind**: ${args.kind}`,
    `**Impact**: ${args.impact ?? 'medium'}`,
    `**Reported by**: ${agent.identity.name} (${agent.role})`,
  ];

  if (agent.issue) lines.push(`**Source issue**: #${agent.issue}`);

  if (args.files?.length) {
    lines.push('', '### Affected files', '');
    for (const f of args.files) lines.push(`- \`${f}\``);
  }

  return lines.join('\n');
}

/**
 * Refactor tool — opportunistic improvement intake for action agents.
 *
 * Creates a labeled discussion in the Loreli category after dedup
 * checks. Existing planner review/revise/promote handles the rest.
 */
export default {
  refactor: {
    title: 'Refactor',
    description: [
      'Flag a bug, code smell, or tech debt you encounter during implementation.',
      'Call immediately on discovery — do not wait until your PR is complete.',
      'Provide kind, title, and description with stable identifiers (function names, class names, patterns).',
      'Optionally include affected files (with optional #R<start>-R<end> range hints) and impact level.',
      'The tool checks for duplicates and creates a Loreli discussion for planning. Action agents only.'
    ].join(' '),
    schema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          description: 'Category of observation.',
          enum: ['bug', 'refactor', 'smell', 'debt']
        },
        title: {
          type: 'string',
          description: 'Concise improvement title.'
        },
        description: {
          type: 'string',
          description: 'Problem statement with stable identifiers (function names, class names, error messages). Not line numbers.'
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Affected file paths. Optionally append #R<start>-R<end> for line range hints, e.g. "src/hub.js#R40-R50".'
        },
        impact: {
          type: 'string',
          description: 'Estimated impact: low, medium, or high. Defaults to medium.',
          enum: ['low', 'medium', 'high']
        }
      },
      required: ['kind', 'title', 'description']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} MCP tool result.
     */
    async exec(args, ctx) {
      if (!KINDS.has(args.kind)) {
        return {
          content: [{ type: 'text', text: `Invalid kind: "${args.kind}". Valid: ${[...KINDS].join(', ')}` }],
          isError: true
        };
      }

      if (!args.title?.trim()) {
        return { content: [{ type: 'text', text: 'title is required.' }], isError: true };
      }

      if (!args.description?.trim()) {
        return { content: [{ type: 'text', text: 'description is required.' }], isError: true };
      }

      if (args.impact && !IMPACTS.has(args.impact)) {
        return {
          content: [{ type: 'text', text: `Invalid impact: "${args.impact}". Valid: ${[...IMPACTS].join(', ')}` }],
          isError: true
        };
      }

      if (args.files?.length) {
        for (const f of args.files) {
          if (!FILE_PATTERN.test(f)) {
            return {
              content: [{ type: 'text', text: `Invalid file entry: "${f}". Use "<path>" or "<path>#R<start>-R<end>".` }],
              isError: true
            };
          }
        }
      }

      if (!ctx.hub) {
        return { content: [{ type: 'text', text: 'Hub not initialized. Run start first.' }], isError: true };
      }

      let agent;
      try {
        agent = await context(ctx);
      } catch (err) {
        return { content: [{ type: 'text', text: err.message }], isError: true };
      }

      if (agent.role !== 'action') {
        return {
          content: [{ type: 'text', text: 'refactor is restricted to action agents.' }],
          isError: true
        };
      }

      // ── Dedup gate ────────────────────────────────────────
      const normalized = args.title.trim().toLowerCase();
      const cat = await ctx.hub.category(agent.repo, 'Loreli');

      // 1. Search existing issues and PRs
      try {
        const existing = await ctx.hub.searchIssues(agent.repo, args.title);
        const match = existing.find(function dup(i) { return titleMatch(normalized, i.title); });
        if (match) {
          log.info(`refactor: dedup hit via issue search — #${match.number}: ${match.title}`);
          return {
            content: [{ type: 'text', text: `Already tracked at #${match.number} (${match.url}). Skipping.` }]
          };
        }
      } catch (err) {
        log.debug(`refactor: issue search failed, proceeding: ${err.message}`);
      }

      // 2. Scan open Loreli discussions with loreli:refactor label
      try {
        const discussions = await ctx.hub.discussions(agent.repo, cat.id);
        const match = discussions.find(function dup(d) {
          return !d.closed &&
            d.labels.includes('loreli:refactor') &&
            titleMatch(normalized, d.title);
        });
        if (match) {
          log.info(`refactor: dedup hit via discussion scan — #${match.number}: ${match.title}`);
          return {
            content: [{ type: 'text', text: `Already tracked at discussion #${match.number} (${match.url}). Skipping.` }]
          };
        }
      } catch (err) {
        log.debug(`refactor: discussion scan failed, proceeding: ${err.message}`);
      }

      // ── Create discussion ─────────────────────────────────
      const scoped = ctx.hub.as(agent.identity, agent.role);
      const labels = [...(agent.identity.labels?.(agent.role) ?? ['loreli']), 'loreli:refactor'];

      const disc = await scoped.discuss(agent.repo, {
        title: `[${args.kind}] ${args.title}`,
        body: body(agent, args),
        categoryId: cat.id,
        repositoryId: cat.repositoryId,
        labels
      });

      log.info(`refactor: created discussion #${disc.number} — [${args.kind}] ${args.title}`);
      return {
        content: [{
          type: 'text',
          text: `Refactor flagged as discussion #${disc.number}: [${args.kind}] ${args.title}\nURL: ${disc.url}`
        }]
      };
    }
  }
};
