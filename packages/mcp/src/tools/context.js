/**
 * Context resolution MCP tool.
 *
 * Exposes the context resolution engine as an MCP tool, auto-exposed
 * as CLI commands by @mcp-layer/cli. Agents invoke via terminal:
 * `loreli tools context --action blame --file src/index.js --line 42`
 *
 * Deliberately excluded from AGENT_TOOLS — agents access via CLI
 * to avoid bloating the conversation context window.
 *
 * @module loreli/mcp/tools/context
 */

import { hub as createHub } from 'loreli/hub';
import { blame, history, search, resolve } from 'loreli/context';
import * as workspace from 'loreli/workspace';
import { logger } from 'loreli/log';
import { repoOf } from './repo.js';

const log = logger('context');

export default {
  context: {
    title: 'Context',
    description: 'Resolve code context — trace lines to PRs, search decisions, view patterns. Best used via CLI: loreli tools context --action blame --file <path> --line <N>',
    schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['blame', 'history', 'search', 'patterns'],
          description: 'The context action to perform.'
        },
        file: { type: 'string', description: 'Relative file path (blame/history).' },
        line: { type: 'number', description: 'Line number (blame).' },
        query: { type: 'string', description: 'Search keywords (search).' },
        limit: { type: 'number', description: 'Max results (history, default 10).' },
        category: { type: 'string', description: 'Filter by category (patterns).' },
        threshold: { type: 'number', description: 'Min occurrences (patterns).' }
      },
      required: ['action']
    },
    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} MCP tool response.
     */
    async exec(args, ctx) {
      if (!ctx.hub) {
        try {
          ctx.hub = createHub({ config: ctx.config });
        } catch (err) {
          return {
            content: [{ type: 'text', text: `Hub initialization failed: ${err.message}. Set GITHUB_TOKEN.` }],
            isError: true
          };
        }
      }

      const repo = repoOf(ctx);
      if (!repo) {
        return {
          content: [{ type: 'text', text: 'No repository configured. Pass --repo, run start, set LORELI_REPO, or set repo in loreli.yml.' }],
          isError: true
        };
      }

      try {
        switch (args.action) {
          case 'blame': {
            if (!args.file || !args.line) {
              return {
                content: [{ type: 'text', text: 'blame requires --file and --line' }],
                isError: true
              };
            }
            const cwd = process.cwd();
            const result = await blame(workspace, ctx.hub, repo, cwd, args.file, args.line);
            log.info(`blame: ${args.file}:${args.line} -> ${result.sha?.slice(0, 7)}`);

            const lines = [
              `## Blame: ${args.file}:${args.line}`,
              '',
              `**Commit**: ${result.sha}`,
              `**Author**: ${result.author}`,
              `**Date**: ${result.date}`,
              `**Summary**: ${result.summary}`
            ];

            if (result.prs.length) {
              lines.push('', '### Associated PRs');
              for (const pr of result.prs) {
                lines.push(`- #${pr.number}: ${pr.title} (${pr.state})`);
              }

              // Resolve the first PR's full chain
              const full = await resolve(ctx.hub, repo, result.prs[0].number);
              if (full.issues.length) {
                lines.push('', '### Linked Issues');
                for (const issue of full.issues) {
                  lines.push(`- #${issue.number}: ${issue.title}`);
                }
              }
              if (full.discussions.length) {
                lines.push('', '### Linked Discussions');
                for (const disc of full.discussions) {
                  lines.push(`- #${disc.number}: ${disc.title}`);
                }
              }
            }

            return { content: [{ type: 'text', text: lines.join('\n') }] };
          }

          case 'history': {
            if (!args.file) {
              return {
                content: [{ type: 'text', text: 'history requires --file' }],
                isError: true
              };
            }
            const cwd = process.cwd();
            const limit = args.limit ?? 10;
            const commits = await history(workspace, ctx.hub, repo, cwd, args.file, { limit });
            log.info(`history: ${args.file} -> ${commits.length} commits`);

            const lines = [`## History: ${args.file}`, ''];
            for (const c of commits) {
              const prRefs = c.prs.length
                ? ` (${c.prs.map(function ref(p) { return `#${p.number}`; }).join(', ')})`
                : '';
              lines.push(`- \`${c.sha.slice(0, 7)}\` ${c.date} — ${c.message}${prRefs}`);
            }

            return { content: [{ type: 'text', text: lines.join('\n') }] };
          }

          case 'search': {
            if (!args.query) {
              return {
                content: [{ type: 'text', text: 'search requires --query' }],
                isError: true
              };
            }
            const results = await search(ctx.hub, repo, args.query);
            log.info(`search: "${args.query}" -> ${results.length} results`);

            const lines = [`## Search: "${args.query}"`, ''];
            for (const r of results) {
              lines.push(`- [${r.type}] #${r.number}: ${r.title}`);
            }
            if (!results.length) lines.push('No results found.');

            return { content: [{ type: 'text', text: lines.join('\n') }] };
          }

          case 'patterns': {
            // Patterns delegates to packages/knowledge (Phase 6)
            // For now, return a placeholder until knowledge package exists
            try {
              const { patterns } = await import('loreli/knowledge');
              const opts = {};
              if (args.category) opts.category = args.category;
              if (args.threshold) opts.threshold = args.threshold;
              const found = await patterns(ctx.hub, repo, opts);

              const lines = ['## Review Patterns', ''];
              for (const p of found) {
                lines.push(`### ${p.summary} (${p.category}, ${p.count} occurrences)`);
                for (const ref of p.refs) {
                  lines.push(`  - PR #${ref.pr}: "${ref.excerpt}"`);
                }
                lines.push('');
              }
              if (!found.length) lines.push('No patterns detected above threshold.');

              return { content: [{ type: 'text', text: lines.join('\n') }] };
            } catch {
              return {
                content: [{ type: 'text', text: 'Knowledge package not yet available. Patterns will be enabled after packages/knowledge is implemented.' }]
              };
            }
          }

          default:
            return {
              content: [{ type: 'text', text: `Unknown action: ${args.action}. Use blame, history, search, or patterns.` }],
              isError: true
            };
        }
      } catch (err) {
        log.error(`context/${args.action} failed: ${err.message}`);
        return {
          content: [{ type: 'text', text: `context/${args.action} failed: ${err.message}` }],
          isError: true
        };
      }
    }
  }
};
