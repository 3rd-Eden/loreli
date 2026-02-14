import { writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Default root directory for agent workspaces.
 * @type {string}
 */
const DEFAULT_ROOT = '/tmp';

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
 * Compute the deterministic workspace path for an agent.
 *
 * All agents get a predictable `loreli-{name}` directory under the
 * workspace root. This convention is shared across factory, orchestrator,
 * and cleanup code to avoid path coordination bugs.
 *
 * @param {string} name - Agent identity name (e.g. 'optimus-0').
 * @param {string} [root='/tmp'] - Base directory for workspaces.
 * @returns {string} Absolute path to the agent's workspace.
 */
export function pathFor(name, root = DEFAULT_ROOT) {
  return join(root, `loreli-${name}`);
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
 * @param {string} cwd - Absolute path to the agent workspace.
 * @returns {Promise<void>}
 */
export async function prepare(cwd) {
  await mkdir(cwd, { recursive: true });

  // wx flag = write-exclusive: create only, error if exists (ignored below)
  const writes = [
    writeFile(join(cwd, '.mcp.json'), MCP_JSON, { flag: 'wx' }),
    mkdir(join(cwd, '.cursor'), { recursive: true })
      .then(() => writeFile(join(cwd, '.cursor', 'mcp.json'), MCP_JSON, { flag: 'wx' })),
    mkdir(join(cwd, '.codex'), { recursive: true })
      .then(() => writeFile(join(cwd, '.codex', 'config.toml'), CODEX_TOML, { flag: 'wx' }))
  ];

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
 * @param {string} repo - Path to the git repository (local bare or checkout).
 * @param {string} branch - Branch to checkout in the worktree.
 * @param {string} name - Agent identity name.
 * @param {string} [root='/tmp'] - Base directory for workspaces.
 * @returns {Promise<string>} Absolute path to the created worktree.
 */
export async function create(repo, branch, name, root = DEFAULT_ROOT) {
  const cwd = pathFor(name, root);
  await run('git', ['-C', repo, 'worktree', 'add', cwd, branch]);
  await prepare(cwd);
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
 * @param {string} [root='/tmp'] - Base directory for workspaces.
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
