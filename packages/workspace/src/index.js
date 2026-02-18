import { readFile, writeFile, mkdir, rm, access, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Default root directory for agent workspaces.
 * Lives under the loreli home so all state is colocated.
 * @type {string}
 */
const DEFAULT_ROOT = join(process.env.LORELI_HOME ?? join(homedir(), '.loreli'), 'workspaces');

/**
 * Loreli MCP server entry for JSON-based CLI tools.
 *
 * @type {{command: string, args: string[]}}
 */
export const ENTRY = { command: 'npx', args: ['loreli', 'mcp'] };

/**
 * MCP config for JSON-based CLI tools (Claude, Cursor).
 *
 * Points the loreli MCP server entry at `npx loreli mcp`, which is
 * the same content bootstrap writes to the target GitHub repo. By
 * scaffolding it into the agent's cwd before spawn, the CLI backend
 * discovers Loreli tools immediately on startup.
 *
 * @type {string}
 */
export const MCP_JSON = JSON.stringify({
  mcpServers: { loreli: ENTRY }
}, null, 2) + '\n';

/**
 * MCP config for TOML-based CLI tools (Codex).
 * @type {string}
 */
export const CODEX_TOML = '[mcp_servers.loreli]\ncommand = "npx"\nargs = ["loreli", "mcp"]\n';

/**
 * Build Codex TOML config, optionally injecting agent context env vars.
 *
 * @param {object} [context] - Agent context for env injection.
 * @param {string} [context.session] - Session ID.
 * @param {string} [context.agent] - Agent identity name.
 * @param {string} [context.repo] - Target repository (owner/name).
 * @returns {string} TOML string for .codex/config.toml.
 */
function codexToml(context) {
  let toml = '[mcp_servers.loreli]\ncommand = "npx"\nargs = ["loreli", "mcp"]\n';
  if (context?.session) {
    toml += `\n[mcp_servers.loreli.env]\nLORELI_SESSION = "${context.session}"\nLORELI_AGENT = "${context.agent}"\nLORELI_REPO = "${context.repo}"\n`;
    if (context.home) toml += `LORELI_HOME = "${context.home}"\n`;
    if (context.token) toml += `GITHUB_TOKEN = "${context.token}"\n`;
  }
  return toml;
}

/**
 * MCP config files to ensure in both local workspaces and remote repos.
 *
 * Each entry lists the file path, format, and the string marker used
 * to detect whether loreli is already configured.
 *
 * @type {Array<{path: string, format: 'json'|'toml', marker: string}>}
 */
export const CONFIGS = [
  { path: '.mcp.json', format: 'json', marker: 'loreli' },
  { path: '.cursor/mcp.json', format: 'json', marker: 'loreli' },
  { path: '.codex/config.toml', format: 'toml', marker: 'mcp_servers.loreli' }
];

/**
 * Generate the common deny shell script content.
 *
 * Produces a bash script that reads JSON from stdin, extracts the
 * command to be executed (supporting both Claude Code `tool_input.command`
 * and Cursor Agent `command` formats), and exits with code 2 (block)
 * if the first token matches a denied command.
 *
 * Exit code 2 is the universal block signal recognized by both
 * Claude Code PreToolUse hooks and Cursor Agent beforeShellExecution hooks.
 *
 * @param {string[]} denied - List of command names to block.
 * @returns {string} Shell script content.
 */
export function denyScript(denied) {
  const pattern = denied.join('|');
  return [
    '#!/bin/bash',
    '# .loreli/deny.sh — Loreli agent command deny hook',
    '# Blocks commands whose first token matches the deny list.',
    '# Exit 2 = block (universal signal for Claude Code and Cursor Agent).',
    '',
    'INPUT=$(cat)',
    'CMD=$(echo "$INPUT" | jq -r \'.tool_input.command // .command // empty\' 2>/dev/null)',
    'FIRST=$(echo "$CMD" | awk \'{print $1}\')',
    '',
    'case "$FIRST" in',
    `  ${pattern}) exit 2 ;;`,
    '  *) exit 0 ;;',
    'esac',
    ''
  ].join('\n');
}

/**
 * Generate Claude Code project hook config content.
 *
 * Produces `.claude/settings.local.json` with a PreToolUse hook that
 * fires for Bash tool invocations, delegating to the common deny script.
 *
 * @returns {string} JSON string for `.claude/settings.local.json`.
 */
export function claudeHooks() {
  return JSON.stringify({
    hooks: {
      PreToolUse: [{
        matcher: 'Bash',
        hooks: [{
          type: 'command',
          command: 'bash "$CLAUDE_PROJECT_DIR/.loreli/deny.sh"'
        }]
      }]
    }
  }, null, 2) + '\n';
}

/**
 * Build a regex matcher string for Cursor's beforeShellExecution hook.
 *
 * Matches commands whose first token is any of the denied binaries.
 * Handles both "cmd args..." (with trailing space) and bare "cmd"
 * (end of string) patterns.
 *
 * @param {string[]} denied - List of command names to match.
 * @returns {string} Regex pattern string.
 */
export function cursorMatcher(denied) {
  const parts = denied.map(function toPattern(cmd) {
    return `^${cmd} |^${cmd}$`;
  });
  return parts.join('|');
}

/**
 * Generate Cursor Agent hook config content.
 *
 * Produces `.cursor/hooks.json` with a beforeShellExecution hook that
 * uses a regex matcher to pre-filter commands, then delegates to the
 * common deny script for the actual block decision.
 *
 * @param {string[]} denied - List of command names to block.
 * @returns {string} JSON string for `.cursor/hooks.json`.
 */
export function cursorHooks(denied) {
  return JSON.stringify({
    version: 1,
    hooks: {
      beforeShellExecution: [{
        command: '.loreli/deny.sh',
        matcher: cursorMatcher(denied)
      }]
    }
  }, null, 2) + '\n';
}

/**
 * Marker string used to identify Loreli's deny hook entry in hooks files.
 * Both Claude and Cursor hook entries reference this script path.
 * @type {string}
 */
const DENY_MARKER = 'deny.sh';

/**
 * Read-merge-write a hook entry into an existing JSON hooks file.
 *
 * Preserves all existing content (hooks, permissions, other keys).
 * Identifies Loreli's entry by searching for the deny marker in the
 * command string. If found, updates in place; otherwise appends.
 *
 * If the file does not exist or contains invalid JSON, starts fresh.
 *
 * @param {string} path - Absolute path to the hooks JSON file.
 * @param {string} key - Hook event name (e.g. 'PreToolUse', 'beforeShellExecution').
 * @param {object} entry - The hook entry object to merge.
 * @param {object} [rootDefaults] - Default root-level keys to set if missing (e.g. `{ version: 1 }`).
 * @returns {Promise<void>}
 */
async function mergeHook(path, key, entry, rootDefaults) {
  let config = {};
  try {
    config = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    // File doesn't exist or isn't valid JSON — start fresh
  }

  // Apply root-level defaults (e.g. Cursor's required `version: 1`)
  if (rootDefaults) {
    for (const [k, v] of Object.entries(rootDefaults)) {
      if (config[k] === undefined) config[k] = v;
    }
  }

  if (!config.hooks) config.hooks = {};
  if (!Array.isArray(config.hooks[key])) config.hooks[key] = [];

  // Find existing Loreli entry by marker in command string.
  // Claude hooks nest command inside `.hooks[0].command`;
  // Cursor hooks use `.command` directly.
  const idx = config.hooks[key].findIndex(
    function isLoreli(h) {
      return h.command?.includes(DENY_MARKER) || h.hooks?.[0]?.command?.includes(DENY_MARKER);
    }
  );

  if (idx >= 0) config.hooks[key][idx] = entry;
  else config.hooks[key].push(entry);

  await writeFile(path, JSON.stringify(config, null, 2) + '\n');
}

/**
 * Ensure a bare mirror of a remote repository exists locally.
 *
 * On first call, clones the repository as a bare repo under
 * `<home>/repos/`. On subsequent calls, fetches to update refs.
 * The bare mirror is shared across all agents and used as the
 * source for `git worktree add` — eliminating per-agent clones.
 *
 * @param {string} url - Repository URL (https or file://).
 * @param {object} [opts] - Options.
 * @param {string} [opts.home] - Loreli home directory (default: ~/.loreli).
 * @param {string} [opts.token] - GitHub token for authenticated clone.
 * @returns {Promise<string>} Absolute path to the bare mirror.
 */
export async function mirror(url, opts = {}) {
  const home = opts.home ?? process.env.LORELI_HOME ?? join(homedir(), '.loreli');
  const reposDir = join(home, 'repos');

  // Derive a stable directory name from the URL
  const slug = url
    .replace(/^file:\/\//, '')
    .replace(/^https?:\/\/[^/]+\//, '')
    .replace(/\.git$/, '')
    .replace(/\//g, '-');

  const dir = join(reposDir, `${slug}.git`);

  // Inject token into HTTPS URLs for authenticated clone/fetch
  let authUrl = url;
  if (opts.token && url.startsWith('https://')) {
    const parsed = new URL(url);
    parsed.username = 'x-access-token';
    parsed.password = opts.token;
    authUrl = parsed.toString();
  }

  try {
    await access(dir);
    await run('git', ['-C', dir, 'fetch', '--prune'], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch {
    await mkdir(reposDir, { recursive: true });
    await run('git', ['clone', '--bare', authUrl, dir], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  }

  return dir;
}

/**
 * Compute the deterministic workspace path for an agent.
 *
 * All agents get a predictable `loreli-{name}` directory under the
 * workspace root. This convention is shared across factory, orchestrator,
 * and cleanup code to avoid path coordination bugs.
 *
 * @param {string} name - Agent identity name (e.g. 'optimus-0').
 * @param {string} [root] - Base directory for workspaces (default: ~/.loreli/workspaces).
 * @returns {string} Absolute path to the agent's workspace.
 */
export function pathFor(name, root = DEFAULT_ROOT) {
  return join(root, `loreli-${name}`);
}

/**
 * Build MCP JSON config content, optionally injecting agent context env vars.
 *
 * When context is provided, the env block enables the agent's MCP server
 * to hydrate session state on startup without the agent knowing its own
 * identifiers — eliminating hallucination vectors.
 *
 * @param {object} [context] - Agent context for env injection.
 * @param {string} [context.session] - Session ID.
 * @param {string} [context.agent] - Agent identity name.
 * @param {string} [context.repo] - Target repository (owner/name).
 * @returns {string} JSON string for .mcp.json files.
 */
function mcpJson(context) {
  const entry = { ...ENTRY };
  if (context?.session) {
    entry.env = {
      LORELI_SESSION: context.session,
      LORELI_AGENT: context.agent,
      LORELI_REPO: context.repo
    };
    // Propagate storage location so the agent subprocess uses the
    // same session directory as the host process that spawned it.
    if (context.home) entry.env.LORELI_HOME = context.home;
    // Propagate token so the agent subprocess can create a hub
    // for stamped GitHub operations via its own MCP tools.
    if (context.token) entry.env.GITHUB_TOKEN = context.token;
  }
  return JSON.stringify({ mcpServers: { loreli: entry } }, null, 2) + '\n';
}

/**
 * Prepare an agent's working directory with MCP configs.
 *
 * Scaffolds the minimum files that CLI backends expect:
 *  - `.mcp.json` — used by Claude's `--mcp-config` flag
 *  - `.cursor/mcp.json` — used by Cursor's workspace discovery
 *  - `.codex/config.toml` — used by Codex's config discovery
 *
 * Uses `{ flag: 'wx' }` (exclusive create) so existing files are
 * never overwritten. This makes prepare() safe to call on a
 * directory that already has configs (e.g. from a repo clone).
 *
 * When context is provided, JSON configs include env vars for
 * LORELI_SESSION, LORELI_AGENT, and LORELI_REPO so the agent's
 * MCP server can hydrate state from the session store on startup.
 *
 * @param {string} cwd - Absolute path to the agent workspace.
 * @param {object} [context] - Agent context for env injection.
 * @param {string} [context.session] - Session ID.
 * @param {string} [context.agent] - Agent identity name.
 * @param {string} [context.repo] - Target repository (owner/name).
 * @returns {Promise<void>}
 */
export async function prepare(cwd, context) {
  await mkdir(cwd, { recursive: true });

  const json = context ? mcpJson(context) : MCP_JSON;

  // When context is provided, always overwrite config files because
  // the session/agent identity changes between runs. Without context,
  // use wx (exclusive create) to avoid clobbering user-modified configs.
  const flag = context ? 'w' : 'wx';
  const toml = context ? codexToml(context) : CODEX_TOML;

  // A .gitignore prevents scaffolding files from being committed to
  // the target repo when commitAndPush() runs after a oneshot agent.
  // Without this, MCP configs, prompts, and deny scripts would pollute
  // the target repository's git history.
  const gitignore = [
    '.mcp.json', '.codex/', '.cursor/', '.claude/', '.loreli/'
  ].join('\n') + '\n';

  const writes = [
    writeFile(join(cwd, '.gitignore'), gitignore, { flag: 'w' }),
    writeFile(join(cwd, '.mcp.json'), json, { flag }),
    mkdir(join(cwd, '.cursor'), { recursive: true })
      .then(() => writeFile(join(cwd, '.cursor', 'mcp.json'), json, { flag })),
    mkdir(join(cwd, '.codex'), { recursive: true })
      .then(() => writeFile(join(cwd, '.codex', 'config.toml'), toml, { flag }))
  ];

  // Scaffold deny enforcement files when a deny list is provided.
  // deny.sh is always overwritten — it's our own directory and the
  // deny list may have changed between sessions.
  // Hooks files are merged to preserve existing repo hooks.
  const denied = context?.denied;
  if (denied?.length) {
    /** @type {object} Claude PreToolUse hook entry for deny enforcement. */
    const claudeEntry = {
      matcher: 'Bash',
      hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/.loreli/deny.sh"' }]
    };

    /** @type {object} Cursor beforeShellExecution hook entry for deny enforcement. */
    const cursorEntry = {
      command: '.loreli/deny.sh',
      matcher: cursorMatcher(denied)
    };

    writes.push(
      mkdir(join(cwd, '.loreli'), { recursive: true })
        .then(() => writeFile(join(cwd, '.loreli', 'deny.sh'), denyScript(denied), { mode: 0o755 })),
      mkdir(join(cwd, '.claude'), { recursive: true })
        .then(() => mergeHook(
          join(cwd, '.claude', 'settings.local.json'),
          'PreToolUse',
          claudeEntry
        )),
      mkdir(join(cwd, '.cursor'), { recursive: true })
        .then(() => mergeHook(
          join(cwd, '.cursor', 'hooks.json'),
          'beforeShellExecution',
          cursorEntry,
          { version: 1 }
        ))
    );
  }

  const results = await Promise.allSettled(writes);

  // wx throws EEXIST when the file already exists — that's expected.
  // Any other error is a real problem.
  for (const result of results) {
    if (result.status === 'rejected' && result.reason?.code !== 'EEXIST') {
      throw result.reason;
    }
  }
}

/**
 * Create a git worktree for an agent.
 *
 * Adds a new worktree at the deterministic path for the agent name,
 * checking out the specified branch. After worktree creation, scaffolds
 * MCP configs so CLI backends discover Loreli tools on startup.
 *
 * When context is provided, MCP config files include agent-specific
 * env vars (session, identity, repo) so the agent's MCP server can
 * hydrate state on startup.
 *
 * @param {string} repo - Path to the git repository (local bare or checkout).
 * @param {string} branch - Branch to checkout in the worktree.
 * @param {string} name - Agent identity name.
 * @param {string} [root] - Base directory for workspaces.
 * @param {object} [context] - Agent context for MCP config env injection.
 * @returns {Promise<string>} Absolute path to the created worktree.
 */
export async function create(repo, branch, name, root = DEFAULT_ROOT, context) {
  const cwd = pathFor(name, root);
  const marker = join(cwd, '.loreli', 'session');

  // Guard: reuse existing workspace only when it belongs to the current
  // session. Stale workspaces from previous sessions carry old branches,
  // commits, and working-tree state that confuse newly spawned agents.
  try {
    await access(join(cwd, '.git'));
    const stored = context?.session
      ? (await readFile(marker, 'utf8').catch(() => '')).trim()
      : null;

    if (!context?.session || stored === context.session) {
      await prepare(cwd, context);
      return cwd;
    }
    // Session mismatch — stale workspace, fall through to fresh clone
  } catch {
    // .git missing or inaccessible — proceed with fresh clone
  }

  // Remove stale workspace from a previous run. Also attempt worktree
  // unregistration in case an older version created this as a worktree.
  try { await run('git', ['-C', repo, 'worktree', 'remove', '--force', cwd]); } catch { /* ok */ }
  await rm(cwd, { recursive: true, force: true });

  // Clone from the bare mirror instead of creating a worktree.
  // Worktrees store metadata (refs, HEAD, index) in the parent bare
  // repo directory. Sandboxed agents (Codex) can only write to their
  // workspace — git operations that touch refs fail silently, forcing
  // agents to waste tokens building .git2/.git-local workarounds.
  // A clone puts .git/ inside the workspace so all git state is local.
  const cloneArgs = ['clone', '--single-branch'];
  if (branch && branch !== 'HEAD') cloneArgs.push('--branch', branch);
  cloneArgs.push(repo, cwd);
  await run('git', cloneArgs);

  // Create a named branch for the agent. A named branch lets agents
  // commit and push without extra setup — no "HEAD (no branch)" state.
  const agentBranch = `${name}/work`;
  await run('git', ['-C', cwd, 'checkout', '-b', agentBranch]);

  // Configure authenticated push URL when context provides credentials.
  // The clone's origin points to the local bare mirror. Agents need to
  // push to GitHub, so override origin with the authenticated URL.
  if (context?.repo && context?.token) {
    const url = `https://x-access-token:${context.token}@github.com/${context.repo}.git`;
    await run('git', ['-C', cwd, 'remote', 'set-url', 'origin', url]);

    // Configure a credential helper that reads GITHUB_TOKEN from the
    // environment. Defense-in-depth: if an agent creates an alternate
    // git directory (e.g. /tmp/git-dir) without our pre-configured
    // push URL, git push will still authenticate via this helper.
    const helper = [
      '#!/bin/sh',
      'echo "protocol=https"',
      'echo "host=github.com"',
      'echo "username=x-access-token"',
      'echo "password=$GITHUB_TOKEN"'
    ].join('\n') + '\n';
    await mkdir(join(cwd, '.loreli'), { recursive: true });
    await writeFile(join(cwd, '.loreli', 'git-credential.sh'), helper, { mode: 0o755 });
    await run('git', ['-C', cwd, 'config', 'credential.helper',
      `!${join(cwd, '.loreli', 'git-credential.sh')}`]);
  }

  // Persist session marker so subsequent spawns in the same session
  // reuse this workspace, but a new session triggers a fresh clone.
  if (context?.session) {
    await mkdir(join(cwd, '.loreli'), { recursive: true });
    await writeFile(marker, context.session, 'utf8');
  }

  await prepare(cwd, context);
  return cwd;
}

/**
 * Remove an agent's workspace directory and git worktree registration.
 *
 * Attempts to remove the git worktree entry first (if the directory
 * was created via `create()`), then force-removes the directory.
 * Silently ignores missing directories and non-worktree paths.
 *
 * @param {string} name - Agent identity name.
 * @param {string} [root] - Base directory for workspaces (default: ~/.loreli/workspaces).
 * @returns {Promise<void>}
 */
export async function clean(name, root = DEFAULT_ROOT) {
  const cwd = pathFor(name, root);

  // Attempt git worktree remove — silently ignore if not a worktree
  try {
    await run('git', ['worktree', 'remove', '--force', cwd]);
  } catch {
    // Not a worktree or already removed — fall through to rm
  }

  await rm(cwd, { recursive: true, force: true });
}

/**
 * Prune workspaces that do not belong to the current session.
 *
 * Reads the `.loreli/session` marker inside each `loreli-*` directory
 * under the workspace root. Workspaces whose marker does not match
 * `sessionId` — or that have no marker — are removed via `clean()`.
 *
 * Non-loreli directories are left untouched.
 *
 * @param {string} sessionId - Current session ID to keep.
 * @param {string} [root] - Base directory for workspaces.
 * @returns {Promise<string[]>} Agent names whose workspaces were removed.
 */
export async function prune(sessionId, root = DEFAULT_ROOT) {
  let entries;
  try {
    entries = await readdir(root);
  } catch {
    return [];
  }

  const PREFIX = 'loreli-';
  const pruned = [];

  for (const entry of entries) {
    if (!entry.startsWith(PREFIX)) continue;

    const name = entry.slice(PREFIX.length);
    const marker = join(root, entry, '.loreli', 'session');

    let owner = '';
    try {
      owner = (await readFile(marker, 'utf8')).trim();
    } catch {
      // No marker — legacy or broken workspace
    }

    if (owner !== sessionId) {
      await rm(join(root, entry), { recursive: true, force: true });
      pruned.push(name);
    }
  }

  return pruned;
}

/**
 * Stage all changes, commit, and push to the remote.
 *
 * Designed for MCP tool use — the PR tool calls this before creating
 * a pull request so agents never need to run shell git commands.
 * This sidesteps macOS `com.apple.provenance` xattr issues that cause
 * Codex models to hallucinate permission errors when they see `@` flags
 * in `ls -la` output and refuse to run `git add`.
 *
 * @param {string} cwd - Workspace directory path.
 * @param {string} message - Commit message.
 * @returns {Promise<{pushed: boolean, sha: string}>} Push result.
 */
/**
 * Reset an agent's workspace branch to the latest remote main.
 *
 * After a one-shot agent completes work on an issue and its PR is
 * created, the workspace branch still has the previous issue's
 * changes. This function fetches the latest remote state and
 * force-recreates the agent's branch from origin/main, giving the
 * agent a clean workspace for the next issue.
 *
 * When an issue number is provided, the branch is named per-issue
 * (`name/issue-N`) so each issue gets its own PR branch. This
 * prevents branch collisions when an agent works on multiple issues
 * sequentially.
 *
 * @param {string} cwd - Workspace directory path.
 * @param {string} name - Agent identity name (used for branch naming).
 * @param {number} [issue] - Optional issue number for per-issue branch naming.
 * @returns {Promise<void>}
 */
export async function reset(cwd, name, issue) {
  await run('git', ['-C', cwd, 'fetch', 'origin']);

  // Discard any uncommitted changes from the previous run
  await run('git', ['-C', cwd, 'checkout', '--', '.']);
  try { await run('git', ['-C', cwd, 'clean', '-fd']); } catch { /* ok */ }

  // Per-issue branches avoid collisions when an agent handles
  // multiple issues sequentially — each issue gets its own PR branch.
  const branch = issue ? `${name}/issue-${issue}` : `${name}/work`;
  await run('git', ['-C', cwd, 'checkout', '-B', branch, 'origin/main']);

  // Keep local main in sync so reviewer agents running
  // `git diff main...` see correct diffs, not stale refs.
  await run('git', ['-C', cwd, 'branch', '-f', 'main', 'origin/main']);
}

/**
 * Checkout a remote branch in a workspace.
 *
 * Fetches the specific branch from origin, discards local changes, and
 * checks out the given remote branch. Used by the review workflow to
 * place reviewer agents on the PR's head branch so they can browse
 * the actual code.
 *
 * The explicit branch fetch is required because agent workspaces are
 * cloned with `--single-branch`, which restricts the default fetch
 * refspec to only the initial branch (main). A bare `fetch origin`
 * would never download PR branches — `git fetch origin <branch>`
 * bypasses that restriction.
 *
 * @param {string} cwd - Workspace directory path.
 * @param {string} branch - Remote branch name (e.g. 'megatron-0/issue-42').
 * @returns {Promise<void>}
 */
export async function checkout(cwd, branch) {
  await run('git', ['-C', cwd, 'fetch', 'origin',
    `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    '+refs/heads/main:refs/remotes/origin/main']);
  await run('git', ['-C', cwd, 'checkout', '--', '.']);
  try { await run('git', ['-C', cwd, 'clean', '-fd']); } catch { /* ok */ }
  await run('git', ['-C', cwd, 'checkout', '-B', branch, `origin/${branch}`]);
  await run('git', ['-C', cwd, 'branch', '-f', 'main', 'origin/main']);
}

/**
 * Check if a workspace has uncommitted or untracked changes.
 *
 * Uses `git status --porcelain` — any output means there are changes.
 * The relay uses this after a oneshot agent exits to decide whether
 * to auto-commit and create a PR on the agent's behalf.
 *
 * @param {string} cwd - Workspace directory path.
 * @returns {Promise<boolean>} True if there are uncommitted changes.
 */
export async function hasChanges(cwd) {
  const { stdout } = await run('git', ['-C', cwd, 'status', '--porcelain']);
  return stdout.trim().length > 0;
}

export async function commitAndPush(cwd, message) {
  await run('git', ['-C', cwd, 'add', '-A']);

  // Unstage scaffolding files after git add -A. If a previous E2E run
  // merged these into main, they're tracked and .gitignore can't prevent
  // `git add -A` from staging modifications. `git reset HEAD` unstages
  // them so the commit diff ONLY contains agent-authored work — no
  // deletions, no modifications to config files. This avoids reviewer
  // agents flagging scaffolding changes as "scope violations."
  // Legacy root-level patterns (.loreli-prompt-*, .loreli-task-*,
  // .loreli-mcp-ready) kept for repos where a previous run leaked
  // these into main. git reset HEAD -- .loreli only covers the
  // directory, not root-level files with a .loreli- prefix.
  const scaffolding = [
    '.mcp.json', '.codex', '.cursor', '.claude', '.loreli', '.gitignore',
    '.loreli-prompt-*', '.loreli-task-*', '.loreli-mcp-ready'
  ];
  for (const pattern of scaffolding) {
    try {
      await run('git', ['-C', cwd, 'reset', 'HEAD', '--', pattern]);
    } catch { /* not staged or not tracked — nothing to unstage */ }
  }

  await run('git', ['-C', cwd, 'commit', '-m', message]);

  const { stdout } = await run('git', ['-C', cwd, 'rev-parse', 'HEAD']);
  const sha = stdout.trim();

  // Push may fail if remote is a local bare mirror (unit tests).
  // The caller decides whether push failure is fatal.
  let pushed = false;
  try {
    await run('git', ['-C', cwd, 'push', '-u', 'origin', 'HEAD']);
    pushed = true;
  } catch { /* push failure is non-fatal — caller may retry */ }

  return { pushed, sha };
}
