# loreli/session

Persistent session storage for detached Loreli agents.

This package manages the `~/.loreli/` state directory where agent sessions and their runtime data are persisted. It exists as a standalone package because session persistence is needed by multiple packages (agent, orchestrator, MCP server) — centralizing it avoids duplication and provides a single, generic solution for `~/.loreli` state management.

## Installation

```bash
pnpm add loreli
```

## Directory Layout

Storage organizes state into per-session directories under `~/.loreli/sessions/`:

```
~/.loreli/
  sessions/
    <session-id>/
      config.json          # Session metadata (id, created, repo, etc.)
      agents/
        optimus-0.json     # Agent runtime state
        megatron-0.json
      logs/                # Session-scoped log files
      registry.json        # Identity registry snapshot
```

## API Reference

### `new Storage(opts?)`

Create a new Storage instance.

- `opts.home` `{string}` — Override the base directory. Falls back to `LORELI_HOME` env var, then `~/.loreli`.

The following example shows the precedence order for resolving the home directory. Options take priority over environment variables, which take priority over the default.

```js
import { Storage } from 'loreli/session';

// Uses ~/.loreli by default
const storage = new Storage();

// Explicit override
const custom = new Storage({ home: '/tmp/test-loreli' });

// Environment variable fallback
// LORELI_HOME=/opt/loreli node app.js
const envStorage = new Storage(); // uses /opt/loreli
```

### `storage.init(id, config?)` → `Promise<string>`

Initialize a session directory. Creates the `agents/` and `logs/` subdirectories and writes `config.json` with the session ID, creation timestamp, and any additional config fields. Returns the session ID.

Safe to call multiple times (idempotent) — existing directories are preserved. The `github.token` field is automatically stripped from the persisted `config.json` to prevent plaintext credential storage on disk.

```js
const id = await storage.init('session-abc', { repo: 'owner/repo', theme: 'transformers' });
```

### `storage.save(sessionId, agentName, data)` → `Promise<void>`

Save agent state to disk. Writes atomically (temp file + rename) to prevent corruption from crashes during write.

The following example shows saving an agent's runtime state, which is typically called during state transitions or periodic checkpoints.

```js
await storage.save('session-abc', 'optimus-0', {
  identity: { name: 'optimus-0', provider: 'openai' },
  state: 'working',
  paneId: '%3',
  claimedIssue: 42
});
```

### `storage.load(sessionId, agentName)` → `Promise<object|null>`

Load agent state from disk. Returns `null` if the agent file does not exist.

```js
const data = await storage.load('session-abc', 'optimus-0');
if (data) {
  console.log(`Agent ${data.identity.name} was in state: ${data.state}`);
}
```

### `storage.agents(sessionId)` → `Promise<string[]>`

List all agent names in a session (filenames without `.json` extension). Returns empty array for missing sessions.

```js
const names = await storage.agents('session-abc');
// ['optimus-0', 'megatron-0']
```

### `storage.sessions()` → `Promise<string[]>`

List all session IDs (directory names under `sessions/`). Returns empty array when no sessions exist.

```js
const ids = await storage.sessions();
// ['session-abc', 'session-def']
```

### `storage.sessionDir(id)` → `string`

Get the absolute path to a session's directory. Synchronous.

```js
storage.sessionDir('session-abc');
// '/Users/you/.loreli/sessions/session-abc'
```

### `storage.remove(id)` → `Promise<void>`

Remove a single session and all its contents (agents, logs, config). Does not throw when the session does not exist.

```js
await storage.remove('session-abc');
```

### `storage.prune(maxAge)` → `Promise<string[]>`

Remove sessions older than `maxAge` milliseconds. Reads each session's `config.json` for the `created` timestamp. Sessions with missing or unparseable config are treated as stale and pruned. Returns an array of pruned session IDs.

Called automatically at bootstrap when `cleanup.autoprune` is `true` (the default), using `cleanup.retention` as the max age.

```js
const pruned = await storage.prune(12 * 60 * 60 * 1000); // 12 hours
// ['old-session-1', 'old-session-2']
```

### `storage.sweep()` → `Promise<string[]>`

Remove known stray files from the loreli home root directory. Files like `mcp-ready` can end up at the root level when the MCP server's working directory happens to be `~/.loreli`. Returns an array of removed file names.

```js
const swept = await storage.sweep();
// ['mcp-ready']
```

### `storage.atomic(filePath, content)` → `Promise<void>`

Write a file atomically using temp file + rename. Used internally by `save()` and `init()`, but exposed for custom state files that need crash-safe writes.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Session directory missing | `load()` and `agents()` return `null` / `[]` — no throw |
| No sessions directory | `sessions()` and `prune()` return `[]` — no throw |
| Missing session for `remove()` | Silent no-op |
| Missing/invalid `config.json` during prune | Session treated as stale and pruned |
| `github.token` in config | Automatically stripped during `init()` |
| File write interrupted | Atomic writes prevent partial files from appearing at the target path |

## Testing

```bash
node --test packages/session/test/index.test.js
```

Tests use temporary directories and do not require tmux.
