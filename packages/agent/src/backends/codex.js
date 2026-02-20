import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CliAgent } from '../cli.js';
import { resolve, env } from '../models.js';
import { codexToml } from 'loreli/workspace';
import { logger } from 'loreli/log';

const log = logger('codex');

/**
 * OpenAI Codex CLI backend. One-shot: runs a command and exits.
 *
 * Each prompt gets a fresh `codex exec` process because Codex CLI
 * exits after completing a single task. The pane is kept alive
 * (remain-on-exit) so output can be captured after the process exits.
 *
 * Flags:
 * - `--full-auto`: auto-approve all tool calls within the sandbox
 * - `--skip-git-repo-check`: run in non-git temp directories
 * - `- < file`: read prompt from stdin (avoids shell injection)
 *
 * @extends CliAgent
 */
export class CodexBackend extends CliAgent {
  /**
   * Return the scaffold descriptor for Codex workspaces.
   *
   * Codex uses TOML config with `env_vars` forwarding for
   * GITHUB_TOKEN — whitelists the parent process env var for
   * forwarding to MCP subprocesses. No hooks (uses `-c
   * rules.prefix_rules` at CLI level instead).
   *
   * @param {object} [context] - Agent context for env/token injection.
   * @returns {object} Scaffold descriptor.
   */
  static scaffold(context) {
    return {
      configs: [
        {
          path: '.codex/config.toml',
          content: codexToml(context),
          marker: 'mcp_servers.loreli',
          format: 'toml'
        }
      ],
      hooks: [],
      files: []
    };
  }
  /**
   * @param {object} opts
   * @param {object} opts.identity - Agent identity.
   * @param {string} opts.role - Agent role.
   * @param {string} opts.cwd - Working directory.
   * @param {string} [opts.model='balanced'] - Model alias or exact string.
   * @param {object} [opts.config] - Config instance for model resolution.
   * @param {string} [opts.prompt] - Initial prompt/task to execute.
   * @param {string} [opts.session='loreli'] - Tmux session name.
   */
  constructor(opts) {
    const model = resolve(opts.model ?? 'balanced', 'codex', 'openai', opts.config);

    const denied = opts.config?.get?.('agents.disallowedTools') ?? [];

    super({
      ...opts,
      command: buildCommand(model, opts.cwd, opts.context, denied),
      oneshot: true
    });

    /** @type {string} Resolved model identifier. */
    this.model = model;

    /** @type {object|undefined} Backend-specific environment variables. */
    this._env = env('codex', opts.config) ?? {};

    // Propagate GITHUB_TOKEN into the Codex process environment so git
    // push can authenticate with GitHub. The token is already in the MCP
    // config (-c flags) for the MCP server subprocess, but git commands
    // run directly as Codex subprocesses and need the token in their env.
    if (opts.context?.token) this._env.GITHUB_TOKEN = opts.context.token;
  }

  /**
   * Spawn a bare shell pane for the Codex agent.
   *
   * Does NOT run `codex exec` yet — Codex is one-shot and requires a
   * prompt. The pane stays alive as an idle shell until {@link send}
   * provides a task. This prevents "No prompt provided" exits and
   * avoids the rapid-death detection marking Codex as degraded
   * before the orchestrator has a chance to dispatch work.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    this.paneId = await this._launch('/bin/sh');
    await this.tmux.set(this.paneId, 'remain-on-exit', 'on');

    log.info(`spawned ${this.identity?.name ?? '?'} in pane ${this.paneId} (awaiting task)`);
    this.transition('spawned');
  }

  /**
   * Send a prompt to the Codex agent.
   *
   * One-shot backends can't receive messages via tmux send-keys after
   * the initial command exits. Each send():
   *  1. Writes the prompt to a file in the cwd
   *  2. Reuses the existing pane if alive (first call after spawn),
   *     or creates a fresh pane if the previous codex process exited
   *  3. Pipes the prompt file via stdin (avoids shell injection)
   *
   * Using `- < file` instead of `"$(cat file)"` prevents expansion
   * of special characters like `$(whoami)` in the prompt text.
   *
   * @param {string} message - The prompt text.
   * @returns {Promise<void>}
   */
  async send(message) {
    if (!this.paneId) throw new Error('Agent not spawned — call spawn() first');
    if (this.canTransition('working')) this.transition('working');

    const dir = join(this.cwd, '.loreli');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `prompt-${Date.now()}.md`);
    await writeFile(file, message, 'utf8');

    const cmd = this._shell(`exec ${this.command} - < '${file}'`, this._env);

    const script = join(dir, `launch-${this.identity?.name ?? 'codex'}.sh`);
    await writeFile(script, `#!/bin/sh\n${cmd}\n`, { mode: 0o755 });

    // Reuse the idle shell pane from spawn() when it's still alive.
    // On subsequent sends the previous codex process has exited and
    // the pane is dead — kill the dead pane first, then create a fresh one.
    // Without this cleanup, remain-on-exit keeps the dead pane alive
    // as an orphan that accumulates on every send() cycle.
    const live = await this.alive();
    if (!live) {
      if (this.paneId) {
        try { await this.tmux.killPane(this.paneId); } catch { /* already gone */ }
      }
      this.paneId = await this._launch('/bin/sh');
      await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    }

    log.info(`${this.identity?.name ?? '?'} sending via ${file}`);
    await this.tmux.send(this.paneId, `exec sh '${script}'`);
  }
}

/**
 * Build `-c` flags for injecting loreli MCP server config into Codex CLI.
 *
 * Codex only reads `~/.codex/config.toml` (global), not the local
 * `.codex/config.toml` in the working directory. The `-c` flag is
 * the only reliable way to add MCP servers at runtime. When context
 * is provided, LORELI_* env vars are also injected so the MCP server
 * subprocess can hydrate session state on startup.
 *
 * @param {object} [context] - Agent context for env injection.
 * @param {string} [context.session] - Session ID.
 * @param {string} [context.agent] - Agent identity name.
 * @param {string} [context.repo] - Target repository (owner/name).
 * @returns {string} `-c` flag string (with leading space) or empty string.
 */
function mcpFlags(context) {
  const flags = [
    `-c 'mcp_servers.loreli.command="npx"'`,
    `-c 'mcp_servers.loreli.args=["loreli", "mcp"]'`
  ];

  if (context?.session) {
    flags.push(`-c 'mcp_servers.loreli.env.LORELI_SESSION="${context.session}"'`);
    flags.push(`-c 'mcp_servers.loreli.env.LORELI_AGENT="${context.agent}"'`);
    flags.push(`-c 'mcp_servers.loreli.env.LORELI_REPO="${context.repo}"'`);
    if (context.home) flags.push(`-c 'mcp_servers.loreli.env.LORELI_HOME="${context.home}"'`);
    if (context.token) flags.push(`-c 'mcp_servers.loreli.env.GITHUB_TOKEN="${context.token}"'`);
  }

  return ' ' + flags.join(' ');
}

/**
 * Build `-c` flags for injecting `rules.prefix_rules` into Codex CLI.
 *
 * Codex supports `rules.prefix_rules` in its `config.toml` to forbid
 * commands by token pattern. Since Codex has no hooks system, this is
 * the only way to block tool execution at the CLI level.
 *
 * @param {string[]} denied - Commands to block.
 * @returns {string} `-c` flag string (with leading space) or empty string.
 */
function rulesFlags(denied) {
  if (!denied?.length) return '';
  const rules = denied.map(function toRule(cmd) {
    return `{pattern=[{token="${cmd}"}], decision="forbidden", justification="Use Loreli MCP tools instead of ${cmd}"}`;
  });
  return ` -c 'rules.prefix_rules=[${rules.join(', ')}]'`;
}

/**
 * Build the codex CLI command string.
 *
 * Flags:
 * - `--full-auto`: auto-approve all tool usage in sandbox
 * - `--skip-git-repo-check`: agent temp dirs may not be git repos
 * - `-C ${cwd}`: set the working directory for codex
 * - `-c mcp_servers.loreli.*`: inject loreli MCP server config
 * - `-c rules.prefix_rules`: inject command deny rules
 *
 * @param {string} model - Resolved model identifier.
 * @param {string} cwd - Working directory.
 * @param {object} [context] - Agent context for MCP env injection.
 * @param {string[]} [denied=[]] - Commands to block via prefix rules.
 * @returns {string} CLI command string.
 */
function buildCommand(model, cwd, context, denied = []) {
  return `codex exec --model ${model} --full-auto --skip-git-repo-check -C '${cwd}'${mcpFlags(context)}${rulesFlags(denied)}`;
}
