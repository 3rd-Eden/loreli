import { EventEmitter } from 'node:events';
import { Factory } from 'loreli/agent';
import { logger } from 'loreli/log';

const log = logger('orchestrator');

/**
 * Generic agent lifecycle coordinator via EventEmitter.
 *
 * Manages spawn/shutdown/kill, reactor polling, stall detection,
 * and activity tracking. Contains zero role-specific logic — all
 * planner/action/review behavior lives in the role packages that
 * subscribe to lifecycle events.
 *
 * @extends EventEmitter
 * @fires Orchestrator#spawned
 * @fires Orchestrator#removed
 * @fires Orchestrator#stall
 */
export class Orchestrator extends EventEmitter {
  /**
   * @param {object} opts
   * @param {object} opts.hub - Hub instance for git hosting operations.
   * @param {object} opts.identityRegistry - Registry for agent identities.
   * @param {object} opts.backendRegistry - Registry for agent backends.
   * @param {object} opts.storage - Persistent storage instance.
   * @param {object} [opts.config] - Config instance from loreli/config.
   */
  constructor({ hub, identityRegistry, backendRegistry, storage, config }) {
    super();

    /** @type {object} Hub for git hosting. */
    this.hub = hub;

    /** @type {object} Identity registry. */
    this.identityRegistry = identityRegistry;

    /** @type {object} Backend registry. */
    this.backendRegistry = backendRegistry;

    /** @type {Factory} Agent factory — centralizes the create+spawn pipeline. */
    this.factory = new Factory({ backends: backendRegistry, identities: identityRegistry, config });

    /** @type {object} Storage for session persistence. */
    this.storage = storage;

    /** @type {object|null} Config instance from loreli/config. */
    this.cfg = config ?? null;

    /** @type {Map<string, object>} Active agents by name. */
    this.agents = new Map();

    /** @type {string|null} Current session ID. */
    this.sessionId = null;

    /** @type {object|null} MCP client identity discovered via sampling. */
    this.clientIdentity = null;

    /** @type {string|null} Target repository in "owner/name" format. */
    this.repo = null;

    /** @type {number} Stall timeout in ms. */
    this.stallTimeout = this.cfg?.get?.('timeouts.stall') ?? 600000;

    /** @type {NodeJS.Timeout|null} Stall detection interval handle. */
    this._monitorHandle = null;

    /** @type {Map<string, string>} Last known activity timestamp per agent. */
    this._lastActivity = new Map();

    /** @type {NodeJS.Timeout|null} Reactor polling interval handle. */
    this._watchHandle = null;

    /** @type {Map<string, function>} Registered reactor handlers by name. */
    this._handlers = new Map();
  }

  /**
   * Initialize the orchestrator for a session.
   *
   * @param {string} sessionId - Session ID.
   * @param {object} config - Session configuration.
   */
  async init(sessionId, config) {
    this.sessionId = sessionId;
    this.config = config;
  }

  // ── Lifecycle ─────────────────────────────────────────

  /**
   * Spawn and register an agent with comprehensive rollback.
   *
   * Tracks each step of the spawn process and undoes them in reverse
   * order on failure. Mirrors claude-code-teams-mcp's rollback pattern
   * where each completed step is tracked and unwound individually.
   *
   * @param {object} agent - Agent instance.
   * @returns {Promise<void>}
   * @fires Orchestrator#spawned
   */
  async spawn(agent) {
    log.info(`spawning agent: ${agent.identity.name} (${agent.role})`);

    /** @type {Array<{step: string, undo: function}>} Completed steps for rollback. */
    const completed = [];

    try {
      // Step 1: Spawn the agent process (tmux pane, API session, etc.)
      await agent.spawn();
      completed.push({
        step: 'spawn',
        undo: async function undoSpawn() {
          try { await agent.stop(); } catch (e) { log.debug(`rollback stop failed: ${e.message}`); }
        }
      });

      // Step 2: Register in the agents map
      this.agents.set(agent.identity.name, agent);
      completed.push({
        step: 'register',
        undo: () => { this.agents.delete(agent.identity.name); }
      });

      // Step 3: Record activity timestamp
      this._lastActivity.set(agent.identity.name, new Date().toISOString());
      completed.push({
        step: 'activity',
        undo: () => { this._lastActivity.delete(agent.identity.name); }
      });

      log.info(`agent spawned: ${agent.identity.name}`);

      /**
       * @event Orchestrator#spawned
       * @type {object}
       * @property {string} name - Agent identity name.
       * @property {string} role - Agent role.
       * @property {string} provider - AI provider.
       */
      this.emit('spawned', {
        name: agent.identity.name,
        role: agent.role,
        provider: agent.identity.provider
      });
    } catch (err) {
      log.error(`spawn failed: ${agent.identity.name} — ${err.message}`);

      // Rollback completed steps in reverse order
      for (let i = completed.length - 1; i >= 0; i--) {
        try {
          await completed[i].undo();
          log.debug(`rollback: undid "${completed[i].step}" for ${agent.identity.name}`);
        } catch (rollbackErr) {
          // Never mask the original error with a rollback failure
          log.warn(`rollback "${completed[i].step}" failed: ${rollbackErr.message}`);
        }
      }

      // Identity release is the caller's responsibility (add_agent tool
      // acquired it, add_agent tool releases it). Spawn only rolls back
      // the steps it owns: process, registration, and activity tracking.
      throw err;
    }
  }

  /**
   * Gracefully shut down an agent using a 3-phase protocol:
   *
   * 1. Send a structured shutdown request with a unique `requestId`
   * 2. Poll for acknowledgment — the agent can accept or continue working
   * 3. On acknowledgment or timeout, force stop and clean up
   *
   * @param {string} name - Agent identity name.
   * @param {number} [timeout] - Timeout before force kill.
   * @param {string} [reason] - Reason for shutdown (passed to agent).
   * @returns {Promise<{acknowledged: boolean}>} Whether the agent acknowledged.
   * @fires Orchestrator#removed
   */
  async shutdown(name, timeout, reason) {
    const agent = this.agents.get(name);
    if (!agent) throw new Error(`Agent "${name}" not found`);

    const shutdownTimeout = timeout ?? this.cfg?.get?.('timeouts.shutdown') ?? 60000;
    const pollInterval = this.cfg?.get?.('timeouts.poll') ?? 2000;
    const requestId = `shutdown-${Date.now()}@${name}`;

    log.info(`shutting down agent: ${name} (timeout: ${shutdownTimeout}ms, requestId: ${requestId})`);

    // Phase 1: Send structured shutdown request
    const shutdownMessage = [
      `**Shutdown Request** (id: ${requestId})`,
      reason ? `Reason: ${reason}` : '',
      'Please finish your current work and shut down gracefully.',
      'Post a comment or signal when ready.'
    ].filter(Boolean).join('\n');

    try {
      await agent.send(shutdownMessage);
    } catch (err) { log.debug(`shutdown message failed for ${name}: ${err.message}`); }

    // Phase 2: Poll for acknowledgment or timeout
    let acknowledged = false;
    const deadline = Date.now() + shutdownTimeout;

    while (Date.now() < deadline) {
      if (agent.state === 'dormant') {
        acknowledged = true;
        break;
      }

      // Check if the agent is still alive — if it exited on its own,
      // treat that as implicit acknowledgment
      try {
        const alive = await agent.alive?.();
        if (alive === false) {
          acknowledged = true;
          break;
        }
      } catch (err) { log.debug(`alive check during shutdown polling failed: ${err.message}`); }

      await new Promise(function wait(r) { setTimeout(r, pollInterval); });
    }

    if (acknowledged) {
      log.info(`agent ${name} acknowledged shutdown`);
    } else {
      log.warn(`agent ${name} did not acknowledge shutdown within ${shutdownTimeout}ms, force stopping`);
    }

    // Phase 3: Force stop and clean up
    await agent.stop();

    this.agents.delete(name);
    this._lastActivity.delete(name);
    this.identityRegistry.release(agent.identity);
    log.info(`agent shut down: ${name}`);

    /**
     * @event Orchestrator#removed
     * @type {object}
     * @property {string} name - Agent identity name.
     * @property {string} reason - 'shutdown' or 'killed'.
     * @property {object} agent - The removed agent instance.
     */
    this.emit('removed', { name, reason: 'shutdown', agent });

    return { acknowledged };
  }

  /**
   * Force kill an agent immediately.
   * Releases any claimed issues so they can be re-claimed.
   *
   * @param {string} name - Agent identity name.
   * @returns {Promise<void>}
   * @fires Orchestrator#removed
   */
  async kill(name) {
    const agent = this.agents.get(name);
    if (!agent) throw new Error(`Agent "${name}" not found`);

    log.warn(`force killing agent: ${name}`);
    await agent.stop();

    this.agents.delete(name);
    this._lastActivity.delete(name);
    this.identityRegistry.release(agent.identity);

    this.emit('removed', { name, reason: 'killed', agent });
  }

  // ── Coordination ──────────────────────────────────────

  /**
   * Find the opposing-provider reviewer for an agent using yin/yang pairing.
   *
   * Delegates to {@link Registry#pair} which owns the cross-provider
   * matching logic.
   *
   * @param {object} agent - The agent to find a reviewer for.
   * @param {Array<object>} reviewers - Available reviewer agents.
   * @returns {object|null} The opposing-provider reviewer, or null.
   */
  pair(agent, reviewers) {
    const match = this.identityRegistry.pair(agent.identity, reviewers);
    if (!match) {
      log.warn(`no opposing-provider reviewer for ${agent.identity.name} (${agent.identity.provider}) — cross-provider review unavailable`);
    }
    return match;
  }

  /**
   * Auto-spawn an agent for a given provider and role when one is not
   * already available. Cross-provider review is the core value proposition;
   * silently skipping it defeats the purpose, so the orchestrator
   * proactively enlists the opposing side.
   *
   * Delegates to {@link Factory#spawn} for the full creation pipeline.
   *
   * @param {string} provider - AI provider to spawn for.
   * @param {string} role - Agent role ('reviewer', 'action', etc.).
   * @param {object} [opts] - Additional options.
   * @returns {Promise<object>} The spawned agent instance.
   */
  async enlist(provider, role, opts = {}) {
    log.info(`enlisting ${role} agent for ${provider} — cross-provider pairing requires it`);

    // If an existing agent uses sampling, reuse that server reference
    // so the new agent communicates through the same MCP transport.
    const peer = [...this.agents.values()].find(function hasSampling(a) {
      return a.server != null;
    });

    const agent = await this.factory.create(provider, role, {
      theme: this.cfg?.get?.('theme'),
      model: this.cfg?.get?.('model'),
      config: this.cfg,
      server: peer?.server,
      ...opts
    });

    await this.spawn(agent);
    return agent;
  }

  /**
   * Record a heartbeat timestamp for an agent. Resets the stall timer.
   *
   * @param {string} name - Agent identity name.
   */
  activity(name) {
    this._lastActivity.set(name, new Date().toISOString());
  }

  // ── Reactor (Polling Loop) ────────────────────────────

  /**
   * Register a reactor handler called on every tick.
   * Role packages register their scan/forward/land handlers here.
   *
   * @param {string} name - Handler name (for logging/debugging).
   * @param {function(string): Promise<void>} handler - Async function receiving repo.
   */
  register(name, handler) {
    this._handlers.set(name, handler);
    log.info(`reactor handler registered: ${name}`);
  }

  /**
   * Execute one polling iteration: call all registered handlers.
   * Each handler receives the repo string. Errors in one handler
   * do not prevent subsequent handlers from running.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<void>}
   */
  async tick(repo) {
    for (const [name, handler] of this._handlers) {
      try {
        await handler(repo);
      } catch (err) {
        log.error(`reactor handler "${name}" failed: ${err.message}`);
      }
    }
  }

  /**
   * Start the polling reactor loop. Calls tick() on a configurable
   * interval (default 60s). The timer is unref()'d so it doesn't
   * keep the process alive in CLI mode or tests.
   *
   * @param {string} repo - Repository in "owner/name" format.
   */
  watch(repo) {
    if (this._watchHandle) return;
    this.repo = repo;

    const interval = this.cfg?.get?.('watch.interval') ?? 60000;
    const self = this;

    log.info(`watcher started for ${repo} (interval: ${interval}ms)`);

    this._watchHandle = setInterval(async function poll() {
      await self.tick(repo);
    }, interval);

    this._watchHandle.unref();
  }

  /**
   * Stop the polling reactor loop.
   */
  unwatch() {
    if (this._watchHandle) {
      clearInterval(this._watchHandle);
      this._watchHandle = null;
      log.info('watcher stopped');
    }
  }

  // ── Monitor (Stall Detection) ─────────────────────────

  /**
   * Start the stall detection monitor with 3-tier escalation.
   *
   * Tier 1 — Nudge (1x stall timeout):
   *   Send a message to the agent asking for status. Emits 'stall'
   *   with severity 'nudge'.
   *
   * Tier 2 — Warning (2x stall timeout):
   *   Emits 'stall' with severity 'warning'. Role packages can
   *   subscribe and post GitHub comments.
   *
   * Tier 3 — Critical (3x stall timeout):
   *   Kills the agent and emits 'stall' with severity 'critical'.
   *
   * @fires Orchestrator#stall
   */
  monitor() {
    if (this._monitorHandle) return;
    log.info('stall detection monitor started');

    const stallTimeout = this.stallTimeout;
    const self = this;

    this._monitorHandle = setInterval(async function checkStalls() {
      const now = Date.now();

      // Snapshot keys to avoid mutation during iteration — Tier 3
      // calls kill() which deletes from self.agents mid-loop.
      const snapshot = [...self.agents.entries()];
      for (const [name, agent] of snapshot) {
        const last = self._lastActivity.get(name);
        if (!last) continue;

        const elapsed = now - new Date(last).getTime();

        if (elapsed > stallTimeout * 3) {
          // Tier 3: Critically stalled — kill and emit
          log.error(`agent ${name} critically stalled (${Math.round(elapsed / 1000)}s) — killing`);

          /**
           * @event Orchestrator#stall
           * @type {object}
           * @property {string} name - Agent identity name.
           * @property {number} elapsed - Time since last activity in ms.
           * @property {string} severity - 'nudge', 'warning', or 'critical'.
           */
          self.emit('stall', { name, elapsed, severity: 'critical' });

          try {
            await self.kill(name);
            log.info(`stall tier 3: agent ${name} killed`);
          } catch (err) {
            log.error(`stall tier 3: kill failed for ${name}: ${err.message}`);
          }
        } else if (elapsed > stallTimeout * 2) {
          // Tier 2: Warning
          log.warn(`agent ${name} stalled tier 2 (${Math.round(elapsed / 1000)}s)`);
          self.emit('stall', { name, elapsed, severity: 'warning' });
        } else if (elapsed > stallTimeout) {
          // Tier 1: Nudge — send a message to the agent
          log.warn(`agent ${name} stalled tier 1 (${Math.round(elapsed / 1000)}s) — nudging`);
          try {
            await agent.send('You appear to be stalled. Please report your current status or continue working.');
            self._lastActivity.set(name, new Date().toISOString());
          } catch (err) { log.debug(`monitor: nudge failed for ${name}: ${err.message}`); }
          self.emit('stall', { name, elapsed, severity: 'nudge' });
        }
      }
    }, Math.min(stallTimeout / 2, 60000));

    this._monitorHandle.unref();
  }

  /**
   * Stop the stall detection monitor.
   */
  stopMonitor() {
    if (this._monitorHandle) {
      clearInterval(this._monitorHandle);
      this._monitorHandle = null;
      log.info('stall detection monitor stopped');
    }
  }
}
