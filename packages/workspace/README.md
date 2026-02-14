# loreli/workspace

Agent environment lifecycle management. Handles local filesystem preparation for CLI-backed agents — creating working directories, scaffolding MCP configs, managing git worktrees, and cleaning up after agent removal.

This package owns the **local** side of agent environments. It does NOT handle remote GitHub scaffolding (that's bootstrap's concern). The distinction: workspace prepares the agent's machine-local working directory; bootstrap scaffolds files in the GitHub repository.

## Research Findings

Evaluated npm packages for git worktree lifecycle (`@kanamara/worktree`, `@johnlindquist/worktree`, `branchlet`, `@camoneart/maestro`). All are interactive CLI tools for developer workflows — none provide a programmatic API suitable for automated agent workspace management. Built from scratch using `node:child_process` for git worktree commands.

## API Reference

### `prepare(cwd)`

Scaffold MCP config files into an agent's working directory so CLI backends discover Loreli tools on startup. Uses exclusive-create (`wx` flag) so existing files are never overwritten — safe to call on directories that already have configs.

Creates:
- `.mcp.json` — Claude's `--mcp-config` flag
- `.cursor/mcp.json` — Cursor's workspace discovery
- `.codex/config.toml` — Codex's config discovery

```js
import { prepare } from 'loreli/workspace';

await prepare('/tmp/loreli-optimus-0');
// Creates .mcp.json, .cursor/mcp.json, .codex/config.toml
// Second call is a no-op (idempotent)
```

| Parameter | Type | Description |
|-----------|------|-------------|
| `cwd` | `string` | Absolute path to the agent workspace |

**Throws**: Filesystem errors other than `EEXIST` (which are expected and silently ignored).

### `pathFor(name)`

Compute the deterministic workspace path for an agent by name. All agents get a predictable location under the workspace root directory.

```js
import { pathFor } from 'loreli/workspace';

pathFor('optimus-0');
// '/tmp/loreli-optimus-0' (default root)

pathFor('optimus-0', '/var/workspaces');
// '/var/workspaces/loreli-optimus-0'
```

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `name` | `string` | — | Agent identity name |
| `root` | `string` | `'/tmp'` | Base directory for workspaces |

**Returns**: `string` — Absolute path to the agent's workspace directory.

### `create(repo, branch, name, root?)`

Create a git worktree for an agent. Clones the repo into a new worktree at the path returned by `pathFor(name, root)`, checking out the specified branch. Calls `prepare()` on the resulting directory.

```js
import { create } from 'loreli/workspace';

const cwd = await create('owner/repo', 'feature-branch', 'optimus-0');
// Clones repo into /tmp/loreli-optimus-0 as a worktree on feature-branch
// MCP configs are scaffolded into the worktree
```

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `repo` | `string` | — | Repository path (local) or "owner/name" for clone |
| `branch` | `string` | — | Branch to checkout in the worktree |
| `name` | `string` | — | Agent identity name |
| `root` | `string` | `'/tmp'` | Base directory for workspaces |

**Returns**: `Promise<string>` — Absolute path to the created worktree.

**Throws**: When `git worktree add` fails (e.g. branch doesn't exist, repo not found).

### `clean(name, root?)`

Remove an agent's workspace directory and its git worktree registration. Called during agent shutdown/kill to reclaim disk space and prevent stale worktree entries.

```js
import { clean } from 'loreli/workspace';

await clean('optimus-0');
// Removes /tmp/loreli-optimus-0 and its worktree entry
```

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `name` | `string` | — | Agent identity name |
| `root` | `string` | `'/tmp'` | Base directory for workspaces |

**Returns**: `Promise<void>`

**Throws**: Only on unexpected filesystem errors. Missing directories are silently ignored.

### Template Constants

Pre-built config content strings exported for both local workspace scaffolding and remote GitHub scaffolding.

| Constant | Description |
|----------|-------------|
| `MCP_JSON` | JSON string for `.mcp.json` and `.cursor/mcp.json` |
| `CODEX_TOML` | TOML string for `.codex/config.toml` |
| `ENTRY` | Object `{ command, args }` for MCP server entries |
| `CONFIGS` | Array of `{ path, format, marker }` for all MCP config locations |

```js
import { MCP_JSON, CODEX_TOML, ENTRY, CONFIGS } from 'loreli/workspace';

// MCP_JSON: '{"mcpServers":{"loreli":{"command":"npx","args":["loreli","mcp"]}}}'
// ENTRY: { command: 'npx', args: ['loreli', 'mcp'] }
// CONFIGS: [{ path: '.mcp.json', format: 'json', marker: 'loreli' }, ...]
```

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `EACCES` | No write permission to workspace root | Check filesystem permissions |
| `git worktree add failed` | Branch or repo doesn't exist | Verify repo is cloned and branch exists |
| `git worktree remove failed` | Worktree is dirty or locked | Force clean or resolve conflicts |

## Scope Boundary

**In scope**: Local filesystem operations — directory creation, file scaffolding, git worktree lifecycle, cleanup.

**Out of scope**: Remote GitHub scaffolding (`hub.write`), tmux pane management (`@loreli/tmux`), agent process lifecycle (`@loreli/agent`).
