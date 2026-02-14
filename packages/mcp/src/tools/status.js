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
      if (args.repo) check.repo(args.repo);

      // When the user explicitly requests a repo but hub is not initialized,
      // tell them to run bootstrap. This matches the pattern in start_work
      // and start_planning. We only guard on args.repo (explicit request),
      // not ctx.repo (set during bootstrap) — agent/storage status still
      // works without GitHub.
      if (args.repo && !ctx.hub) {
        return { content: [{ type: 'text', text: 'Run bootstrap first to initialize the hub.' }], isError: true };
      }

      const repo = args.repo ?? ctx.repo;
      const lines = [`Team Status for ${repo ?? 'unknown repo'}`];

      // --- Agent States ---
      const orch = ctx.orchestrator;
      const agents = orch ? [...orch.agents.entries()] : [];
      lines.push('', `Agents: ${agents.length}`);

      for (const [name, agent] of agents) {
        lines.push(`  ${name} | ${agent.role ?? '?'} | ${agent.state ?? '?'} | ${agent.identity?.provider ?? '?'}`);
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

      // --- Awaiting human review (from storage) ---
      const sessions = ctx.storage?.sessions ? await ctx.storage.sessions() : [];
      const gated = [];

      for (const sid of sessions) {
        const agentNames = ctx.storage?.agents ? await ctx.storage.agents(sid) : [];
        for (const name of agentNames) {
          let data;
          try {
            data = await ctx.storage.load(sid, name);
          } catch { continue; }

          if (data?.state === 'awaiting_human') {
            const elapsed = data.gatedAt
              ? Math.round((Date.now() - new Date(data.gatedAt).getTime()) / 60000)
              : 0;
            gated.push({
              session: sid,
              name: data.identity?.name ?? name,
              reviewers: data.reviewers ?? [],
              waiting: `${elapsed}m`
            });
          }
        }
      }

      if (gated.length) {
        lines.push('', `Awaiting human review: ${gated.length}`);
        for (const g of gated) {
          lines.push(`  ${g.name} — reviewers: ${g.reviewers.join(', ')} — waiting: ${g.waiting}`);
        }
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
