import { Role, Session, models } from '../../../agent/src/index.js';
import { definitions } from '../../../hub/src/index.js';
import { logger } from '../../../log/src/index.js';

const log = logger('agents');

/**
 * Resolve which backend to use for a given provider.
 * Prefers the provider's native backend, falls back to default.
 * Cursor is a multi-provider backend available as explicit override.
 *
 * @param {object} registry - BackendRegistry instance.
 * @param {string} provider - AI provider name.
 * @param {string} [explicit] - Explicitly requested backend name.
 * @returns {string} Backend name.
 */
function resolveBackend(registry, provider, explicit) {
  if (explicit && registry.has(explicit)) return explicit;

  // Map providers to their preferred native backend
  const preferred = { anthropic: 'claude', openai: 'codex' };
  const name = preferred[provider];
  if (name && registry.has(name)) return name;

  // Cursor is available as a fallback for any provider
  if (registry.has('cursor')) return 'cursor';

  return registry.defaultBackend();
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
      const { provider, role } = args;
      const modelAlias = args.model ?? ctx.config?.get?.('model') ?? 'balanced';
      const theme = args.theme ?? ctx.config?.get?.('theme') ?? 'transformers';
      const repo = ctx.repo;

      // Resolve model alias to concrete identifier
      const model = models.resolve(modelAlias, provider);
      log.info(`add_agent: provider=${provider} role=${role} model=${model} theme=${theme}`);

      // Acquire themed identity
      const identity = ctx.identityRegistry.acquire(theme, provider, model);

      // Ensure model-specific labels exist (model labels are not known at bootstrap)
      if (ctx.hub && repo && ctx.config?.get?.('labels.track') !== false) {
        await ctx.hub.ensure(repo, definitions(identity.labels(role)));
      }

      // Resolve backend
      const backendName = resolveBackend(ctx.backendRegistry, provider, args.backend);
      log.debug(`resolved backend: ${backendName} for identity ${identity.name}`);
      const cwd = repo ? `/tmp/loreli-${identity.name}` : process.cwd();

      // Build prompt from role template, including labels for agent awareness
      const prompt = await new Role(role).prompt({
        name: identity.name,
        repo: repo ?? 'unknown',
        faction: identity.faction,
        provider,
        model,
        labels: identity.labels(role)
      });

      // Create the agent instance via backend registry
      let agent;
      try {
        agent = ctx.backendRegistry.create(backendName, {
          identity,
          role,
          cwd,
          model: modelAlias,
          prompt
        });
      } catch (err) {
        // Rollback identity on failure
        ctx.identityRegistry.release(identity);
        throw err;
      }

      // Spawn via orchestrator
      try {
        await ctx.orchestrator.spawn(agent);
      } catch (err) {
        ctx.identityRegistry.release(identity);
        throw err;
      }

      // Persist session state
      const session = new Session({
        identity: identity.toJSON(),
        role,
        backend: backendName,
        paneId: agent.paneId ?? null,
        repo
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
