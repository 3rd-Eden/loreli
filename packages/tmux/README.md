# loreli/tmux

Zero-dependency Node.js wrapper for tmux with pane-level control.

This package exists because no adequate Node.js tmux library provides pane-level management. It wraps the `tmux` CLI binary with a clean async API, mapping each method ~1:1 to a tmux command.

## Installation

```bash
pnpm add loreli
```

Requires `tmux` to be installed on the system (`brew install tmux` on macOS, `apt install tmux` on Linux).

## API Reference

### `Tmux.available()`

Static method. Returns `true` if tmux is on PATH, `false` otherwise. Does not throw.

```js
import { Tmux } from 'loreli/tmux';

if (Tmux.available()) {
  const tmux = new Tmux();
}
```

### `new Tmux()`

Creates a new Tmux instance. All subsequent methods are called on this instance.

### Session Management

#### `tmux.create(name)` → `Promise<void>`

Create a new detached tmux session. Throws if a session with the same name already exists.

#### `tmux.kill(name)` → `Promise<void>`

Kill (destroy) a tmux session. Throws if the session does not exist.

#### `tmux.list()` → `Promise<string[]>`

List all active tmux session names. Returns an empty array when no server is running.

#### `tmux.has(name)` → `Promise<boolean>`

Check whether a session with the given name exists.

### Pane Management

#### `tmux.split(session, opts?)` → `Promise<string>`

Split the current window into a new pane. Returns the new pane ID (e.g. `%3`).

| Option | Type | Description |
|--------|------|-------------|
| `cwd` | `string` | Working directory for the new pane |
| `vertical` | `boolean` | Split vertically instead of horizontally |

#### `tmux.send(target, text)` → `Promise<void>`

Send keystrokes followed by Enter to a pane. The `target` is a pane ID (e.g. `%3`).

#### `tmux.capture(target, lines?)` → `Promise<string>`

Capture the visible content of a pane. Uses `-J` to join wrapped lines. Default capture depth is 500 lines.

#### `tmux.panes(session)` → `Promise<Array<{id, pid, active, title}>>`

List panes in a session with metadata.

#### `tmux.alive(target)` → `Promise<boolean>`

Check whether a specific pane still exists and its process is running. Uses `list-panes` with filtering for reliable detection.

#### `tmux.killPane(target)` → `Promise<void>`

Kill a specific pane by ID.

#### `tmux.set(target, option, value)` → `Promise<void>`

Set a pane-level option. Commonly used with `remain-on-exit` for one-shot agent backends:

```js
await tmux.set(paneId, 'remain-on-exit', 'on');
```

## Error Handling

| Scenario | Error |
|----------|-------|
| tmux not installed | `Tmux.available()` returns `false`; instance methods throw with the underlying stderr message |
| Session already exists | `create()` throws `Session "<name>" already exists` |
| Session not found | `kill()` throws with tmux's error message |
| Pane not found | `killPane()`, `send()`, `capture()` throw with tmux's error message |

## Configuration via loreli/config

When used through Loreli's orchestration layer, the following tmux settings are configurable via `loreli.yml`:

| Config Key | Default | Description |
|------------|---------|-------------|
| `tmux.session` | `loreli` | Tmux session name used by `CliAgent` |
| `tmux.capture` | `500` | Number of history lines captured by `capture()` |

These values are resolved through `loreli/config`'s four-layer resolution (bootstrap params > `loreli.yml` > env vars > defaults). When using `loreli/tmux` directly without the orchestration layer, the defaults above apply.

## Testing

```bash
node --test packages/tmux/test/index.test.js
```

Tests require tmux to be installed on the system.
