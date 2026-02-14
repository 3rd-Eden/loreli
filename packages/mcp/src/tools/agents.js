import { Session, models } from 'loreli/agent';
import { prepare } from 'loreli/workspace';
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

        const cwd = repo ? `/tmp/loreli-${identity.name}` : process.cwd();
        await prepare(cwd);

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
        const agent = ctx.backendRegistry.create(backendName, opts);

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

  list_agents: {
    title: 'List Agents',
    description: 'Show all agents with their state, identity, role, and current work.',
    schema: { type: 'object', properties: {} },

    /**
     * @param {object} _args - Tool arguments (none).
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Agent list.
     */
    async exec(_args, ctx) {
      const agents = [...ctx.orchestrator.agents.entries()];

      if (!agents.length) {
        return { content: [{ type: 'text', text: 'No agents registered.' }] };
      }

      const lines = agents.map(function format([name, agent]) {
        return [
          name,
          agent.identity?.faction ?? 'unknown',
          agent.identity?.provider ?? 'unknown',
          agent.role ?? 'unknown',
          agent.state ?? 'unknown'
        ].join(' | ');
      });

      return {
        content: [{
          type: 'text',
          text: `Name | Faction | Provider | Role | State\n${lines.join('\n')}`
        }]
      };
    }
  },

  health_check: {
    title: 'Health Check',
    description: 'Query whether a specific agent (or all agents) is alive and responsive. Returns state, last activity, and pane status.',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Agent identity name. Omit to check all agents.' }
      }
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Health report.
     */
    async exec(args, ctx) {
      if (args.name) check.name(args.name);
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

  shutdown_agent: {
    title: 'Shutdown Agent',
    description: 'Initiate graceful shutdown: sends request, agent finishes current work, responds, then cleanup. Escalates to force_kill after timeout.',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Agent identity name to shut down.' }
      },
      required: ['name']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Shutdown result.
     */
    async exec(args, ctx) {
      check.name(args.name);
      const { name } = args;

      try {
        await ctx.orchestrator.shutdown(name);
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

      return {
        content: [{ type: 'text', text: `Agent "${name}" shut down successfully.` }]
      };
    }
  },

  force_kill: {
    title: 'Force Kill',
    description: 'Immediately terminate a stuck or misbehaving agent. Kills tmux pane, cleans up session. Last resort.',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Agent identity name to force kill.' }
      },
      required: ['name']
    },

    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Kill result.
     */
    async exec(args, ctx) {
      check.name(args.name);
      const { name } = args;

      try {
        await ctx.orchestrator.kill(name);
      } catch (err) {
        return { content: [{ type: 'text', text: err.message }], isError: true };
      }

      // Update storage to reflect killed state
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

      return {
        content: [{ type: 'text', text: `Agent "${name}" force killed.` }]
      };
    }
  }
};
