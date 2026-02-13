# loreli/log

Structured, session-aware logging for all Loreli packages. Writes to both console and `~/.loreli/` log files with per-agent log separation.

## API Reference

### `logger(pkg)` → Logger

Create or retrieve a logger scoped to a package name. Every entry is tagged with `{ package: pkg }`.

```js
import { logger } from 'loreli/log';

const log = logger('agent');
log.info('claimed issue', { issue: 42 });
log.warn('rate limit approaching', { remaining: 50 });
log.error('spawn failed', { error: 'binary not found' });
log.debug('tmux capture', { paneId: '%3' });
```

### `logger(pkg).agent(name)` → Logger

Create a per-agent sub-logger. Writes to a dedicated `<name>.log` file and tags every entry with `{ agent: name }`.

```js
const log = logger('agent');
const agentLog = log.agent('optimus-0');
agentLog.info('PR created', { pr: 17 });
// -> writes to ~/.loreli/sessions/<id>/logs/optimus-0.log
```

### `bind(opts)`

Bind the logging subsystem to a session. After binding, all loggers gain a file transport.

| Option | Type | Description |
|--------|------|-------------|
| `session` | `string` | Session ID — logs write to `~/.loreli/sessions/<session>/logs/` |
| `home` | `string` | Override the base directory (default: `~/.loreli/`) |

```js
import { bind } from 'loreli/log';
bind({ session: 'a1b2c3d4', home: process.env.LORELI_HOME });
```

When only `home` is provided (no session), logs write to `<home>/loreli.log` as a pre-session fallback.

### `reset()`

Clear all cached loggers and state. Used in tests to ensure isolation between runs.

## Log File Layout

```
~/.loreli/
  loreli.log                             (pre-session fallback)
  sessions/
    a1b2c3d4/
      logs/
        orchestrator.log                 (server-level events)
        optimus-0.log                    (per-agent log)
        megatron-0.log
```

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `LORELI_LOG_LEVEL` | `info` | Console log level (`error`, `warn`, `info`, `debug`) |
| `LORELI_HOME` | `~/.loreli/` | Base directory for log files |

File transport always writes at `debug` level in JSON format for post-mortem analysis. Console transport respects `LORELI_LOG_LEVEL`.

### Configuration via loreli/config

When used through Loreli's orchestration layer, logging settings are configurable via `loreli.yml`:

| Config Key | Default | Description |
|------------|---------|-------------|
| `log.level` | `info` | Console log level |
| `log.maxSize` | `10485760` | Max size per log file in bytes (10 MB) |
| `log.maxFiles` | `3` | Number of rotated log files to keep |

The `LORELI_LOG_LEVEL` environment variable still works and is resolved as an environment layer in config's resolution chain (between `loreli.yml` and built-in defaults).

## Design Decisions

- **Lazy file transport**: File transport is only added after `bind()`. Before that, only console is active.
- **Per-agent isolation**: Each agent gets its own log file for easy debugging.
- **Size-based rotation**: 10MB per file, 3 rotated files kept.
- **JSON file format**: Machine-parseable for CI/monitoring. Console uses human-readable format.
