import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CliAgent } from '../cli.js';
import { resolve, env } from '../models.js';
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
   * Spawn the Codex CLI in a tmux pane.
   *
   * Writes the full command to a launcher script to avoid `tmux send-keys`
   * length limitations — Codex commands include inline MCP config flags
   * that easily exceed terminal line buffers.
   *
   * Uses the safe oneshot pattern: launch a bare `/bin/sh`, set
   * `remain-on-exit`, then send a short `sh script.sh` command.
   *
   * @returns {Promise<void>}
   */
  async spawn() {
    const cmd = this._shell(`exec ${this.command}`, this._env);
    const dir = join(this.cwd, '.loreli');
    await mkdir(dir, { recursive: true });
    const script = join(dir, `launch-${this.identity?.name ?? 'codex'}.sh`);
    await writeFile(script, `#!/bin/sh\n${cmd}\n`, { mode: 0o755 });

    this.paneId = await this._launch('/bin/sh');
    await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    // `exec` replaces the parent shell so the pane's PID becomes the
    // script's process. When codex exits, pane_dead=1 and relay()
    // detects completion. Without exec, the parent shell survives
    // and alive() never returns false.
    await this.tmux.send(this.paneId, `exec sh '${script}'`);

    log.info(`spawning ${this.identity?.name ?? '?'} in pane ${this.paneId}: ${this.command}`);
    this.transition('spawned');
  }

  /**
   * Send a prompt to the Codex agent.
   *
   * One-shot backends can't receive messages via tmux send-keys after
   * the initial command exits. Each send():
   *  1. Writes the prompt to a file in the cwd
   *  2. Kills the old pane (previous codex already exited)
   *  3. Builds an inline command and spawns a fresh tmux window
   *  4. Pipes the prompt file via stdin (avoids shell injection)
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

    try { await this.tmux.killPane(this.paneId); } catch { /* may already be dead */ }

    // Stdin piping: `codex exec ... - < file` reads prompt from stdin.
    // Safe from shell injection — file content is never interpolated.
    const cmd = this._shell(`exec ${this.command} - < '${file}'`, this._env);
    log.info(`${this.identity?.name ?? '?'} re-sending via ${file}`);

    // Write full command to launcher script to avoid tmux send-keys
    // length limitations — the command with env exports and -c flags
    // easily exceeds terminal line buffers.
    const script = join(dir, `launch-${this.identity?.name ?? 'codex'}.sh`);
    await writeFile(script, `#!/bin/sh\n${cmd}\n`, { mode: 0o755 });

    // Safe oneshot pattern: bare shell, set remain-on-exit, then send.
    // Uses _launch() instead of tmux.window() because killing the old
    // pane may have destroyed the last window in the session — _launch
    // recreates the session when needed.
    this.paneId = await this._launch('/bin/sh');
    await this.tmux.set(this.paneId, 'remain-on-exit', 'on');
    // exec replaces parent shell — pane dies when codex exits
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
