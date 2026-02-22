import { has } from 'loreli/marker';
import { select } from './repo.js';
import { check } from 'loreli/config';

export default {
  team_status: {
    title: 'Team Status',
    description: 'Dashboard showing open issues, active PRs, agent states, review loops, merged count, and PRs awaiting human review.',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository (owner/name).' }
      }
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Status dashboard.
     */
    async exec(args, ctx) {
      // Validate repo format eagerly before any other guard so callers always
      // get a thrown error on malformed input regardless of hub state.
      if (args.repo) check.repo(args.repo);

      // When the user explicitly requests a repo but hub is not initialized,
      // tell them to run start. This matches the pattern in start_work
      // and start_planning. We only guard on args.repo (explicit request),
      // not ctx.repo (set during start) — agent/storage status still
      // works without GitHub.
      if (args.repo && !ctx.hub) {
        return { content: [{ type: 'text', text: 'Run start first to initialize the hub.' }], isError: true };
      }

      const repo = select(args.repo, ctx);
      const lines = [`Team Status for ${repo ?? 'unknown repo'}`];

      // --- Agent States ---
      const orch = ctx.orchestrator;
      if (orch?.reconcile) await orch.reconcile();
      const agents = orch ? [...orch.agents.entries()] : [];
      lines.push('', `Agents: ${agents.length}`);

      for (const [name, agent] of agents) {
        lines.push(`  ${name} | ${agent.role ?? '?'} | ${agent.state ?? '?'} | ${agent.identity?.provider ?? '?'}`);

        try {
          if (typeof agent.capture === 'function') {
            const output = (await agent.capture(20))?.trim();
            if (output) {
              lines.push(`  Terminal:\n${output.split('\n').map(function indent(l) { return `    ${l}`; }).join('\n')}`);
            } else {
              lines.push('  Terminal: (no output)');
            }
          }
        } catch { lines.push('  Terminal: (unavailable)'); }
      }

      // --- Live GitHub data (only if hub is available) ---
      if (ctx.hub && repo) {
        try {
          const [openIssues, openPRs, closedPRs] = await Promise.all([
            ctx.hub.issues(repo, { state: 'open' }),
            ctx.hub.pulls(repo, { state: 'open' }),
            ctx.hub.pulls(repo, { state: 'closed' })
          ]);

          const merged = closedPRs.filter(function isMerged(pr) { return pr.merged; });

          lines.push('', `Open issues: ${openIssues.length}`);
          lines.push(`Open PRs: ${openPRs.length}`);
          lines.push(`Merged PRs: ${merged.length}`);

          // Match PRs to agents by branch naming convention: {agent-name}/issue-{number}
          if (openPRs.length) {
            lines.push('', 'Active PRs:');
            for (const pr of openPRs) {
              const branchMatch = pr.head.match(/^(.+)\/issue-(\d+)$/);
              const agentName = branchMatch ? branchMatch[1] : 'unknown';
              const issueNum = branchMatch ? `#${branchMatch[2]}` : '?';

              // Count review rounds
              let reviewCount = 0;
              try {
                const revs = await ctx.hub.reviews(repo, pr.number);
                reviewCount = revs.length;
              } catch { /* best-effort */ }

              lines.push(`  PR #${pr.number}: ${pr.title} (agent: ${agentName}, issue: ${issueNum}, reviews: ${reviewCount})`);
            }
          }
        } catch {
          lines.push('', 'GitHub data: unavailable (hub error)');
        }
      }

      // --- Awaiting human review (from GitHub) ---
      // Derive HITL state from GitHub labels and markers instead of local
      // session storage. Any participant can see PRs awaiting human
      // attention via the loreli:needs-attention label and hitl marker.
      if (ctx.hub && repo) {
        try {
          const needsAttention = (await ctx.hub.pulls(repo, { state: 'open' }))
            .filter(function isGated(pr) {
              return pr.labels?.some(function isNA(l) {
                return (l.name ?? l) === 'loreli:needs-attention';
              });
            });

          if (needsAttention.length) {
            lines.push('', `Awaiting human review: ${needsAttention.length}`);
            for (const pr of needsAttention) {
              let elapsed = 0;
              try {
                const comments = await ctx.hub.comments(repo, pr.number);
                const hitlComment = comments.find(function isHitl(c) {
                  return has(c.body, 'hitl');
                });
                if (hitlComment) {
                  const ts = hitlComment.created ?? hitlComment.created_at;
                  elapsed = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
                }
              } catch { /* best-effort */ }

              // Extract reviewers from PR requested_reviewers if available
              const reviewers = pr.requested_reviewers?.map(function name(r) { return r.login ?? r; }) ?? [];

              lines.push(`  PR #${pr.number}: ${pr.title} — reviewers: ${reviewers.join(', ') || 'none'} — waiting: ${elapsed}m`);
            }
          }
        } catch { /* best-effort — fall through */ }
      }

      // --- Rate Limit ---
      if (ctx.hub?.rates) {
        const rl = ctx.hub.rates();
        if (rl.remaining !== null) {
          const pct = rl.ratio !== null ? ` (${Math.round(rl.ratio * 100)}%)` : '';
          const resetStr = rl.reset ? ` resets ${rl.reset}` : '';
          lines.push('', `Rate limit: ${rl.remaining}/${rl.limit}${pct}${resetStr}`);
        }
      }

      return {
        content: [{ type: 'text', text: lines.join('\n') }]
      };
    }
  }
};
