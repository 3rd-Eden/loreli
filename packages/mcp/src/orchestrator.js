import { Role } from '../../agent/src/index.js';
import { logger } from '../../log/src/index.js';

const log = logger('orchestrator');

/**
 * Regex to strip ANSI escape codes from terminal output.
 * Mirrors the reference _ANSI_ESCAPE_RE pattern.
 *
 * @type {RegExp}
 */
const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/g;

/**
 * Maximum characters for one-shot relay output posted as a GitHub comment.
 * Mirrors the reference _ONE_SHOT_RESULT_MAX_CHARS = 12000.
 *
 * @type {number}
 */
const ONE_SHOT_MAX_CHARS = 12000;

/**
 * One-shot relay timeout in milliseconds (15 minutes).
 *
 * @type {number}
 */
const ONE_SHOT_TIMEOUT = 15 * 60 * 1000;

/**
 * Workflow engine managing the full orchestration lifecycle:
 * plan -> refine -> action -> review -> merge.
 *
 * The orchestrator coordinates agents, monitors activity,
 * detects stalls, and manages the claim-work-review loop.
 */
export class Orchestrator {
  /**
   * @param {object} opts
   * @param {object} opts.hub - Hub instance for git hosting operations.
   * @param {object} opts.identityRegistry - Registry for agent identities.
   * @param {object} opts.backendRegistry - Registry for agent backends.
   * @param {object} opts.storage - Persistent storage instance.
   * @param {object} [opts.config] - Config instance from loreli/config.
   */
  constructor({ hub, identityRegistry, backendRegistry, storage, config }) {
    /** @type {object} Hub for git hosting. */
    this.hub = hub;

    /** @type {object} Identity registry. */
    this.identityRegistry = identityRegistry;

    /** @type {object} Backend registry. */
    this.backendRegistry = backendRegistry;

    /** @type {object} Storage for session persistence. */
    this.storage = storage;

    /** @type {object|null} Config instance from loreli/config. */
    this.cfg = config ?? null;

    /** @type {Map<string, object>} Active agents by name. */
    this.agents = new Map();

    /** @type {string|null} Current session ID. */
    this.sessionId = null;

    /** @type {number} Stall timeout in ms. */
    this.stallTimeout = this.cfg?.get?.('timeouts.stall') ?? 600000;

    /** @type {NodeJS.Timeout|null} Stall detection interval handle. */
    this._monitorHandle = null;

    /** @type {Map<string, string>} Last known activity timestamp per agent. */
    this._lastActivity = new Map();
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

  /**
   * Spawn and register an agent.
   *
   * @param {object} agent - Agent instance.
   * @returns {Promise<void>}
   */
  async spawn(agent) {
    log.info(`spawning agent: ${agent.identity.name} (${agent.role})`);
    try {
      await agent.spawn();
      this.agents.set(agent.identity.name, agent);
      this._lastActivity.set(agent.identity.name, new Date().toISOString());
      log.info(`agent spawned: ${agent.identity.name}`);
    } catch (err) {
      log.error(`spawn failed: ${agent.identity.name} — ${err.message}`);
      if (agent.identity) {
        this.identityRegistry.release(agent.identity);
      }
      throw err;
    }
  }

  /**
   * Gracefully shut down an agent.
   *
   * @param {string} name - Agent identity name.
   * @param {number} [timeout] - Timeout before force kill.
   * @returns {Promise<void>}
   */
  async shutdown(name, timeout) {
    const agent = this.agents.get(name);
    if (!agent) throw new Error(`Agent "${name}" not found`);

    const shutdownTimeout = timeout ?? this.cfg?.get?.('timeouts.shutdown') ?? 60000;
    const pollInterval = this.cfg?.get?.('timeouts.poll') ?? 2000;

    log.info(`shutting down agent: ${name} (timeout: ${shutdownTimeout}ms)`);

    // Send shutdown request
    try {
      await agent.send('Please finish your current work and shut down gracefully.');
    } catch { /* agent may not be responsive */ }

    // Wait for acknowledgement or timeout
    const deadline = Date.now() + shutdownTimeout;
    while (Date.now() < deadline) {
      if (agent.state === 'dormant') break;
      await new Promise(function wait(r) { setTimeout(r, pollInterval); });
    }

    // Force stop if still alive
    await agent.stop();
    this.agents.delete(name);
    this._lastActivity.delete(name);
    this.identityRegistry.release(agent.identity);
    log.info(`agent shut down: ${name}`);
  }

  /**
   * Force kill an agent immediately.
   *
   * @param {string} name - Agent identity name.
   * @returns {Promise<void>}
   */
  async kill(name) {
    const agent = this.agents.get(name);
    if (!agent) throw new Error(`Agent "${name}" not found`);

    log.warn(`force killing agent: ${name}`);
    await agent.stop();
    this.agents.delete(name);
    this._lastActivity.delete(name);
    this.identityRegistry.release(agent.identity);
  }

  /**
   * Dispatch the planning workflow to planner agents.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {string} objective - What should be planned.
   * @returns {Promise<{planners: string[], boardId: string}>}
   */
  async plan(repo, objective) {
    log.info(`planning: ${repo} — objective: ${objective}`);
    const planners = [...this.agents.values()]
      .filter(function isPlanner(a) { return a.role === 'planner'; });

    if (!planners.length) throw new Error('No planner agents available');

    const board = await this.hub.board(repo, 'Loreli');
    const dispatched = [];

    for (const agent of planners) {
      const prompt = await new Role('planner').prompt({
        name: agent.identity.name,
        repo,
        faction: agent.identity.faction,
        provider: agent.identity.provider,
        model: agent.identity.model,
        objective,
        labels: agent.identity.labels?.('planner')
      });

      await agent.send(prompt);
      this._lastActivity.set(agent.identity.name, new Date().toISOString());
      dispatched.push(agent.identity.name);
    }

    log.info(`planning dispatched to ${dispatched.length} planners`);
    return { planners: dispatched, boardId: board.id };
  }

  /**
   * Dispatch the work cycle to action agents.
   * Assigns unclaimed issues round-robin, pairs each with a reviewer.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @returns {Promise<Array<{issue: number, agent: string, reviewer: string|null}>>}
   */
  async work(repo) {
    log.info(`work cycle: ${repo}`);
    const actions = [...this.agents.values()]
      .filter(function isAction(a) { return a.role === 'action'; });

    if (!actions.length) throw new Error('No action agents available');

    const reviewers = [...this.agents.values()]
      .filter(function isReviewer(a) { return a.role === 'reviewer'; });

    // Fetch unclaimed issues
    const openIssues = await this.hub.issues(repo, { state: 'open' });
    const unclaimed = [];
    for (const issue of openIssues) {
      const claimer = await this.hub.claimant(repo, issue.number);
      if (!claimer) unclaimed.push(issue);
    }

    const assignments = [];
    for (let i = 0; i < Math.min(unclaimed.length, actions.length); i++) {
      const issue = unclaimed[i];
      const agent = actions[i];
      const reviewer = reviewers.length ? reviewers[i % reviewers.length] : null;

      const prompt = await new Role('action').prompt({
        name: agent.identity.name,
        repo,
        faction: agent.identity.faction,
        provider: agent.identity.provider,
        model: agent.identity.model,
        issue: `#${issue.number}: ${issue.title}\n\n${issue.body}`,
        labels: agent.identity.labels?.('action')
      });

      // Claim the issue on GitHub so other agents know it's taken
      await this.hub.claim(repo, issue.number, agent.identity);
      log.info(`${agent.identity.name} claimed #${issue.number}: ${issue.title}`);

      // Apply agent labels to the claimed issue
      if (agent.identity.labels) {
        try {
          await this.hub.label(repo, issue.number, agent.identity.labels(agent.role));
        } catch { /* best-effort labeling */ }
      }

      await agent.send(prompt);
      this._lastActivity.set(agent.identity.name, new Date().toISOString());

      assignments.push({
        issue: issue.number,
        agent: agent.identity.name,
        reviewer: reviewer?.identity?.name ?? null
      });
    }

    return assignments;
  }

  /**
   * Activate the human merge gate for a PR.
   * Requests review, assigns reviewers, kills active agents, and records
   * the gate timestamp for later watch polling.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} pr - Pull request number.
   * @returns {Promise<{gatedAt: string, reviewers: string[]}>}
   */
  async gate(repo, pr) {
    log.info(`gating PR #${pr} on ${repo}`);
    const reviewers = this.cfg?.get?.('reviewers') ?? [];
    if (!reviewers.length) throw new Error('No reviewers configured for human gate');

    await this.hub.request(repo, pr, reviewers);
    await this.hub.assign(repo, pr, reviewers);

    // Post summary comment tagging reviewers
    const mentions = reviewers.map(function mention(r) { return `@${r}`; }).join(', ');
    await this.hub.comment(repo, pr,
      `**Human review required**\n\nAgent review is complete. ${mentions} — please review and merge when satisfied.`
    );

    // Kill all active agents for this session
    const names = [...this.agents.keys()];
    for (const name of names) {
      await this.kill(name);
    }

    const gatedAt = new Date().toISOString();
    return { gatedAt, reviewers };
  }

  /**
   * Handle human feedback on a gated PR by spawning a fresh action agent.
   * The agent addresses the feedback, pushes changes, and re-requests review.
   *
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} pr - Pull request number.
   * @param {Array<{author: string, body: string}>} feedback - Human comments.
   * @returns {Promise<{reworkAgent: string, gatedAt: string}>}
   */
  async rework(repo, pr, feedback) {
    log.info(`rework PR #${pr} on ${repo} with ${feedback.length} feedback items`);

    const reviewers = this.cfg?.get?.('reviewers') ?? [];
    const feedbackSummary = feedback.map(function format(f) {
      return `@${f.author}: ${f.body}`;
    }).join('\n');

    // Try existing action agent first
    let agent = [...this.agents.values()]
      .find(function isAction(a) { return a.role === 'action'; });

    // If no agents exist (gate killed them all), spawn a fresh one
    if (!agent) {
      log.info('no agents available for rework — spawning fresh action agent');

      await this.backendRegistry.discover();
      const theme = this.cfg?.get?.('theme') ?? 'transformers';
      const defaultProvider = this.backendRegistry.providers()[0] ?? 'anthropic';
      const identity = this.identityRegistry.acquire(theme, defaultProvider);

      const backendName = this.backendRegistry.defaultBackend();
      const cwd = `/tmp/loreli-${identity.name}`;

      agent = this.backendRegistry.create(backendName, {
        identity,
        role: 'action',
        cwd,
        model: this.cfg?.get?.('model') ?? 'balanced'
      });

      await this.spawn(agent);
    }

    // Build a prompt with the human feedback
    const prompt = await new Role('action').prompt({
      name: agent.identity.name,
      repo,
      faction: agent.identity.faction,
      provider: agent.identity.provider,
      model: agent.identity.model,
      labels: agent.identity.labels?.('action'),
      humanGate: {
        feedback: feedback.map(function mapFeedback(f) {
          return { author: f.author, body: f.body };
        }),
        reviewer: reviewers[0] ?? 'reviewer'
      }
    });

    await agent.send(prompt);
    this._lastActivity.set(agent.identity.name, new Date().toISOString());

    // Re-request review after rework
    const gatedAt = new Date().toISOString();
    if (reviewers.length) {
      await this.hub.request(repo, pr, reviewers);
      await this.hub.assign(repo, pr, reviewers);
    }

    log.info(`rework agent: ${agent.identity.name}`);
    return { reworkAgent: agent.identity.name, gatedAt, feedbackSummary };
  }

  /**
   * Start the stall detection monitor.
   * Periodically checks agent activity and nudges stalled agents.
   *
   * @returns {void}
   */
  monitor() {
    if (this._monitorHandle) return; // already running
    log.info('stall detection monitor started');

    const stallTimeout = this.stallTimeout;
    const self = this;

    this._monitorHandle = setInterval(async function checkStalls() {
      const now = Date.now();

      for (const [name, agent] of self.agents) {
        const last = self._lastActivity.get(name);
        if (!last) continue;

        const elapsed = now - new Date(last).getTime();

        if (elapsed > stallTimeout * 2) {
          log.error(`agent ${name} critically stalled (${Math.round(elapsed / 1000)}s)`);
          agent.emit?.('stall', { name, elapsed, severity: 'critical' });
        } else if (elapsed > stallTimeout) {
          log.warn(`agent ${name} stalled (${Math.round(elapsed / 1000)}s), nudging`);
          // Stalled — send a nudge
          try {
            await agent.send('You appear to be stalled. Please report your current status or continue working.');
            self._lastActivity.set(name, new Date().toISOString());
          } catch { /* agent may be dead */ }
          agent.emit?.('stall', { name, elapsed, severity: 'warning' });
        }
      }
    }, Math.min(stallTimeout / 2, 60000)); // check at half the stall timeout, max every 60s
  }

  /**
   * Stop the stall detection monitor.
   *
   * @returns {void}
   */
  stopMonitor() {
    if (this._monitorHandle) {
      clearInterval(this._monitorHandle);
      this._monitorHandle = null;
      log.info('stall detection monitor stopped');
    }
  }

  /**
   * Start a one-shot relay for a non-interactive agent.
   * Polls until the agent process exits, captures output, strips ANSI,
   * and posts as a GitHub comment. Mirrors the reference _relay_one_shot_result.
   *
   * @param {object} agent - The one-shot agent instance.
   * @param {string} repo - Repository in "owner/name" format.
   * @param {number} issueNumber - Issue number for posting results.
   * @returns {Promise<void>}
   */
  async relay(agent, repo, issueNumber) {
    log.info(`relay started for ${agent.identity.name} on #${issueNumber}`);
    const startTime = Date.now();
    const pollMs = 500;

    // Phase 1: Poll until agent process dies or timeout
    while (Date.now() - startTime < ONE_SHOT_TIMEOUT) {
      const alive = await agent.alive();
      if (!alive) break;
      await new Promise(function wait(r) { setTimeout(r, pollMs); });
    }

    // Phase 2: Capture output
    let output = '';
    try {
      output = await agent.capture();
    } catch { /* capture may fail if pane is gone */ }

    // Phase 3: Strip ANSI escape codes
    output = output.replace(ANSI_RE, '');

    // Phase 4: Truncate and relay as GitHub comment
    if (output.length > ONE_SHOT_MAX_CHARS) {
      output = output.slice(-ONE_SHOT_MAX_CHARS);
      output = `...(truncated)\n${output}`;
    }

    const timedOut = Date.now() - startTime >= ONE_SHOT_TIMEOUT;
    const header = timedOut
      ? `**One-shot agent timed out** (${agent.identity.name})\n\nPartial output:`
      : `**One-shot agent completed** (${agent.identity.name})\n\nOutput:`;

    if (this.hub && repo && issueNumber) {
      try {
        await this.hub.comment(repo, issueNumber, `${header}\n\n\`\`\`\n${output}\n\`\`\``);
      } catch { /* best-effort comment posting */ }
    }

    // Phase 5: Cleanup
    try {
      await agent.stop();
    } catch { /* pane may already be dead */ }

    this.agents.delete(agent.identity.name);
    this._lastActivity.delete(agent.identity.name);
  }
}
