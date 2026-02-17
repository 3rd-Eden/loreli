import { Session, models } from 'loreli/agent';
import { prepare, pathFor, mirror, create as createWorktree } from 'loreli/workspace';
import { definitions } from 'loreli/hub';
import { logger } from 'loreli/log';
import { check } from 'loreli/config';

const log = logger('agents');

/**
 * Persist session state and build the MCP result for a spawned agent.
 *
 * @param {object} identity - Agent identity.
 * @param {string} provider - AI provider name.
 * @param {string} model - Resolved model identifier.
 * @param {string} role - Agent role.
 * @param {string} backendName - Backend used.
 * @param {object} agent - The spawned agent instance.
 * @param {object} ctx - Execution context.
 * @returns {Promise<object>} MCP tool result.
 */
async function buildResult(identity, provider, model, role, backendName, agent, ctx) {
  const session = new Session({
    identity: identity.toJSON(),
    role,
    backend: backendName,
    paneId: agent.paneId ?? null,
    repo: ctx.repo
  });

  if (ctx.sessionId) {
    await ctx.storage.save(ctx.sessionId, identity.name, session.toJSON());
  }

  return {
    content: [{
      type: 'text',
      text: [
        `Agent spawned: ${identity.name}`,
        `Faction: ${identity.faction}`,
        `Provider: ${provider}`,
        `Model: ${model}`,
        `Role: ${role}`,
        `Backend: ${backendName}`,
        agent.paneId ? `Pane: ${agent.paneId}` : ''
      ].filter(Boolean).join('\n')
    }]
  };
}

export default {
  add_agent: {
    title: 'Add Agent',
    description: 'Add an agent to the team. Acquires a themed identity, selects a backend, and prepares the agent for spawning.',
    schema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: 'AI provider: openai, anthropic, or multi (for cursor-agent).' },
        role: { type: 'string', description: 'Agent role: planner, action, or reviewer.' },
        model: { type: 'string', description: 'Model alias (fast/balanced/powerful) or exact model string.' },
        theme: { type: 'string', description: 'Override theme for this agent.' }
      },
      required: ['provider', 'role']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Agent spawn result.
     */
    async exec(args, ctx) {
      // Validate inputs before any side effects
      check.provider(args.provider);
      check.role(args.role);
      if (args.theme) check.theme(args.theme);

      const { provider, role } = args;
      const modelAlias = args.model ?? ctx.config?.get?.('model') ?? 'balanced';
      const theme = args.theme ?? ctx.config?.get?.('theme') ?? 'transformers';
      const repo = ctx.repo;

      // Resolve backend first — model resolution needs the backend name
      const backendName = ctx.backendRegistry.resolve(provider, args.backend);

      // Resolve model alias to concrete identifier via backend-specific config
      const model = models.resolve(modelAlias, backendName, provider, ctx.config);
      log.info(`add_agent: provider=${provider} role=${role} model=${model} backend=${backendName} theme=${theme}`);

      // Acquire themed identity — tracked for rollback
      const identity = ctx.identityRegistry.acquire(theme, provider, model);

      /** @type {Array<{step: string, undo: function}>} Steps for rollback. */
      const steps = [{
        step: 'identity',
        undo() { ctx.identityRegistry.release(identity); }
      }];

      try {
        // Ensure model-specific labels exist (model labels are not known at bootstrap)
        if (ctx.hub && repo && ctx.config?.get?.('labels.track') !== false) {
          await ctx.hub.ensure(repo, definitions(identity.labels(role)));
          // Labels are idempotent — no meaningful undo needed
        }

        log.debug(`resolved backend: ${backendName} for identity ${identity.name}`);

        const denied = ctx.config?.get?.('agents.disallowedTools') ?? [];
        const wsContext = ctx.sessionId ? {
          session: ctx.sessionId,
          agent: identity.name,
          repo,
          home: ctx.storage?.home,
          token: process.env.GITHUB_TOKEN,
          denied
        } : undefined;

        // When we have full orchestration context, create a git worktree
        // from a shared bare mirror. The agent starts with the repo
        // already checked out — no cloning needed. Falls back to plain
        // config scaffolding for sampling backends or when repo is unknown.
        let cwd;
        if (wsContext?.repo && wsContext?.home && backendName !== 'sampling') {
          const url = `https://github.com/${repo}.git`;
          const bare = await mirror(url, { home: wsContext.home, token: wsContext.token });
          cwd = await createWorktree(bare, 'HEAD', identity.name, undefined, wsContext);
          log.info(`worktree ready at ${cwd} from mirror of ${repo}`);
        } else {
          cwd = repo ? pathFor(identity.name) : process.cwd();
          await prepare(cwd, wsContext);
        }

        // Build prompt from the workflow's template for this role
        const workflow = { planner: ctx.planner, action: ctx.action, reviewer: ctx.review }[role];
        const prompt = await workflow.render({
          name: identity.name,
          repo: repo ?? 'unknown',
          faction: identity.faction,
          provider,
          model,
          labels: identity.labels(role)
        });

        // Create the agent instance via backend registry.
        // SamplingBackend needs the MCP SDK Server for createMessage().
        const opts = { identity, role, cwd, model: modelAlias, prompt, config: ctx.config };
        if (backendName === 'sampling') opts.server = ctx.server?.server;
        if (wsContext) opts.context = wsContext;
        const agent = ctx.backendRegistry.create(backendName, opts);

        // Persist session data BEFORE spawn so the agent's MCP server
        // subprocess can hydrate from storage on startup. The agent
        // process starts during spawn() and immediately reads session
        // data via _hydrate() — a race condition if we save afterward.
        if (ctx.sessionId) {
          const session = new Session({
            identity: identity.toJSON(),
            role,
            backend: backendName,
            paneId: null, // not yet known — updated after spawn
            repo: ctx.repo
          });
          await ctx.storage.save(ctx.sessionId, identity.name, session.toJSON());
        }

        // Spawn via orchestrator (has its own internal rollback)
        await ctx.orchestrator.spawn(agent);

        // Cross-provider validation: warn when yin/yang adversarial pairing is incomplete
        if (role === 'reviewer') {
          const opposing = ctx.identityRegistry.opposite(identity);
          const hasAction = [...ctx.orchestrator.agents.values()]
            .some(function has(a) { return a.role === 'action' && a.identity.provider === opposing.provider; });
          if (!hasAction) {
            log.warn(`reviewer ${identity.name} (${provider}) has no opposing-provider action agent — cross-provider review unavailable`);
          }
        }

        if (role === 'action') {
          const opposing = ctx.identityRegistry.opposite(identity);
          const hasReviewer = [...ctx.orchestrator.agents.values()]
            .some(function has(a) { return a.role === 'reviewer' && a.identity.provider === opposing.provider; });
          if (!hasReviewer) {
            log.warn(`action ${identity.name} (${provider}) has no opposing-provider reviewer — cross-provider review unavailable`);
          }
        }

        return buildResult(identity, provider, model, role, backendName, agent, ctx);
      } catch (err) {
        // Rollback all completed steps in reverse
        for (let i = steps.length - 1; i >= 0; i--) {
          try {
            await steps[i].undo();
            log.debug(`add_agent rollback: undid "${steps[i].step}"`);
          } catch (rollbackErr) {
            log.warn(`add_agent rollback "${steps[i].step}" failed: ${rollbackErr.message}`);
          }
        }
        throw err;
      }

    }
  },

  agents: {
    title: 'Agents',
    description: [
      'Query the state of your agent team. Use this to list all registered agents',
      'or check whether a specific agent is alive and responsive.',
      '',
      'Actions:',
      '- "list": Show all agents with their name, faction, provider, role, and state.',
      '- "check": Query liveness of a specific agent (provide name) or all agents.',
      '  Returns health status including alive flag, state, and pane ID.'
    ].join('\n'),
    schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Operation: "list" or "check".',
          enum: ['list', 'check']
        },
        name: { type: 'string', description: 'Agent identity name (required for single-agent check, omit for all).' }
      },
      required: ['action']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Agent list or health report.
     */
    async exec(args, ctx) {
      const { action } = args;

      if (action !== 'list' && action !== 'check') {
        return {
          content: [{ type: 'text', text: `Unknown action: "${action}". Valid: list, check` }],
          isError: true
        };
      }

      if (args.name) check.name(args.name);

      if (action === 'list') {
        const agents = [...ctx.orchestrator.agents.entries()];

        if (!agents.length) {
          return { content: [{ type: 'text', text: 'No agents registered.' }] };
        }

        const lines = agents.map(function format([name, agent]) {
          return [
            name,
            agent.identity?.theme ?? 'unknown',
            agent.identity?.faction ?? 'unknown',
            agent.identity?.provider ?? 'unknown',
            agent.role ?? 'unknown',
            agent.state ?? 'unknown'
          ].join(' | ');
        });

        return {
          content: [{
            type: 'text',
            text: `Name | Theme | Faction | Provider | Role | State\n${lines.join('\n')}`
          }]
        };
      }

      // action === 'check'
      const orch = ctx.orchestrator;

      if (args.name) {
        const agent = orch.agents.get(args.name);
        if (!agent) {
          return { content: [{ type: 'text', text: `Agent "${args.name}" not found.` }], isError: true };
        }

        const alive = await agent.alive();
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              name: args.name,
              alive,
              state: agent.state,
              role: agent.role,
              paneId: agent.paneId ?? null
            }, null, 2)
          }]
        };
      }

      // Check all agents
      const results = [];
      for (const [name, agent] of orch.agents) {
        const alive = await agent.alive();
        results.push({ name, alive, state: agent.state, role: agent.role });
      }

      return {
        content: [{
          type: 'text',
          text: results.length
            ? JSON.stringify(results, null, 2)
            : 'No agents to check.'
        }]
      };
    }
  },

  stop: {
    title: 'Stop Agent',
    description: [
      'Stop an agent by name. Use "shutdown" for graceful termination (agent finishes',
      'current work, then cleans up) or "kill" for immediate forced termination of a',
      'stuck or misbehaving agent. Graceful shutdown escalates to kill after timeout.',
      '',
      'Actions:',
      '- "shutdown": Graceful stop. Agent completes current task, responds, then exits.',
      '- "kill": Immediate forced termination. Kills tmux pane, cleans up session. Last resort.'
    ].join('\n'),
    schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Operation: "shutdown" or "kill".',
          enum: ['shutdown', 'kill']
        },
        name: { type: 'string', description: 'Agent identity name to stop.' }
      },
      required: ['action', 'name']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Stop result.
     */
    async exec(args, ctx) {
      const { action, name } = args;

      if (action !== 'shutdown' && action !== 'kill') {
        return {
          content: [{ type: 'text', text: `Unknown action: "${action}". Valid: shutdown, kill` }],
          isError: true
        };
      }

      check.name(name);

      try {
        if (action === 'shutdown') {
          await ctx.orchestrator.shutdown(name);
        } else {
          await ctx.orchestrator.kill(name);
        }
      } catch (err) {
        return { content: [{ type: 'text', text: err.message }], isError: true };
      }

      // Update storage to reflect dormant state
      if (ctx.sessionId) {
        try {
          const data = await ctx.storage.load(ctx.sessionId, name);
          if (data) {
            data.state = 'dormant';
            data.lastActivity = new Date().toISOString();
            await ctx.storage.save(ctx.sessionId, name, data);
          }
        } catch { /* storage update is best-effort */ }
      }

      const verb = action === 'shutdown' ? 'shut down' : 'force killed';
      return {
        content: [{ type: 'text', text: `Agent "${name}" ${verb} successfully.` }]
      };
    }
  }
};
