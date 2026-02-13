# loreli/config

Centralized configuration for Loreli. Reads `loreli.yml` from target repositories, merges with bootstrap parameters and environment variables, and provides typed defaults for every configurable value in the system.

## How It Works

```mermaid
flowchart TD
  BP["Bootstrap Params"] --> Merge["Config.merge()"]
  YML["loreli.yml (repo)"] --> Load["Config.load()"]
  Load --> Resolve["Config.get(path)"]
  Merge --> Resolve
  DOT[".env file"] --> LoadEnv["loadEnv()"]
  LoadEnv --> PEnv["process.env"]
  PEnv --> Resolve
  DEF["Built-in Defaults"] --> Resolve
  Resolve --> Value["Resolved Value"]
```

Config values are resolved through four layers, highest priority first:

1. **Bootstrap tool params** -- explicit per-invocation overrides via `config.merge()`
2. **`loreli.yml`** -- repo-level config read via `hub.read()` during `config.load()`
3. **Environment variables** -- shell env and `.env` file (via `loadEnv()`)
4. **Built-in defaults** -- hardcoded in `defaults.js`

## API Reference

### `new Config()`

Creates a config instance with empty layers. All `get()` calls return built-in defaults until `load()` or `merge()` is called.

### `config.load(hub, repo)` -> `Promise<boolean>`

Read `loreli.yml` from the target repo root via `hub.read()`. Returns `true` if the file was found, `false` otherwise. When the file is missing, defaults apply gracefully.

The following example demonstrates loading config from a repo, which is the first step in bootstrap:

```js
import { Config } from 'loreli/config';

const config = new Config();
const found = await config.load(hub, 'owner/repo');
// found === true if loreli.yml exists
```

### `config.merge(overrides)`

Apply a plain object on top of all other layers. Nested objects are shallow-merged one level deep. Values are validated through the schema -- invalid types are silently discarded.

The following example shows how bootstrap params override file-level config:

```js
config.merge({ theme: 'pokemon', reviewers: ['alice'] });
config.get('theme'); // 'pokemon' (overridden)
```

### `config.get(path)` -> `*`

Resolve a config value through all layers using dot-notation. Returns `undefined` for completely unknown paths.

The following example demonstrates accessing nested and top-level values:

```js
config.get('theme');           // 'transformers'
config.get('merge.method');    // 'squash'
config.get('timeouts.stall');  // 600000
config.get('reviewers');       // []
```

### `config.toJSON()` -> `object`

Serialize the fully resolved config to a plain object, walking every default key and resolving each through the layer chain. Used for session persistence.

### `config.found` -> `boolean`

Whether `loreli.yml` was found during the last `load()` call. Used by bootstrap to decide if the file needs scaffolding.

### `loadEnv(path?)` -> `boolean`

Load a `.env` file into `process.env` using Node's built-in `process.loadEnvFile()`. Variables already present in the shell environment are **not** overwritten, so shell exports always win.

Returns `true` if the file was loaded, `false` if it does not exist. Any other I/O error is re-thrown.

The following example demonstrates loading a `.env` file before creating a `Config` instance, which is the recommended pattern for local development and testing. The loaded variables flow into `Config.get()` through the existing env layer — no extra wiring needed:

```js
import { loadEnv, Config } from 'loreli/config';

loadEnv();                       // loads .env from cwd (silent no-op if missing)
const config = new Config();
config.get('github.token');      // resolves GITHUB_TOKEN from .env
config.get('log.level');         // resolves LORELI_LOG_LEVEL from .env
```

The following example shows loading from an explicit path, which is useful in tests or CI where the `.env` file lives in a non-standard location:

```js
import { loadEnv } from 'loreli/config';

const found = loadEnv('/path/to/project/.env.test');
// found === true if the file existed
```

> **Note:** `loadEnv` uses Node's built-in `process.loadEnvFile()` (available since Node 20.12). No external dependencies are required. The project targets Node >= 24.

## `loreli.yml` Schema

This file lives in the **target repository** root (the repo agents work on). It is scaffolded by bootstrap if absent.

```yaml
# loreli.yml — repo-level orchestration config

# --- Identity ---
theme: transformers          # transformers | pokemon | marvel | digimon

# --- Merge gate ---
reviewers: []                # GitHub usernames; empty = auto-merge
merge:
  method: squash             # squash | merge | rebase
  gate: auto                 # auto | human (inferred from reviewers if omitted)
  base: main                 # default PR base branch

# --- Agent defaults ---
model: balanced              # fast | balanced | powerful | exact model string

# --- Timeouts (ms) ---
timeouts:
  stall: 600000              # 10 min — agent stall detection
  shutdown: 60000            # 1 min — graceful shutdown before force kill
  poll: 2000                 # poll interval during shutdown

# --- Logging ---
log:
  level: info                # error | warn | info | debug | trace
  maxSize: 10485760          # 10 MB per log file
  maxFiles: 3                # rotation file count

# --- Tmux ---
tmux:
  session: loreli            # tmux session name
  capture: 500               # history lines for pane capture
```

## Built-in Defaults

Every configurable value has a default in `defaults.js`. These are the lowest-priority layer and apply when no other layer provides a value:

| Key | Default | Description |
|-----|---------|-------------|
| `theme` | `transformers` | Agent naming theme |
| `reviewers` | `[]` | Human reviewers (empty = auto-merge) |
| `model` | `balanced` | Default model alias |
| `merge.method` | `squash` | PR merge method |
| `merge.gate` | `auto` | Merge gate mode |
| `merge.base` | `main` | Default PR base branch |
| `timeouts.stall` | `600000` | Agent stall detection (ms) |
| `timeouts.shutdown` | `60000` | Graceful shutdown timeout (ms) |
| `timeouts.poll` | `2000` | Poll interval (ms) |
| `log.level` | `info` | Console log level |
| `log.maxSize` | `10485760` | Max log file size (bytes) |
| `log.maxFiles` | `3` | Rotated log file count |
| `tmux.session` | `loreli` | Tmux session name |
| `tmux.capture` | `500` | Pane capture history lines |

## Environment Variable Mapping

Only a subset of config values can be overridden via environment variables. These variables can come from the shell or from a `.env` file loaded via `loadEnv()`:

| Config Path | Environment Variable | Purpose |
|-------------|---------------------|---------|
| `log.level` | `LORELI_LOG_LEVEL` | Override default log level |
| `github.token` | `GITHUB_TOKEN` | GitHub API token for hub |

Environment variables sit between the file layer and built-in defaults in resolution priority. Shell-set variables take precedence over `.env` file values.

Additional env vars recognized by other packages but not routed through `Config.get()`:

| Variable | Package | Purpose |
|----------|---------|---------|
| `LORELI_HOME` | mcp, agent, log | Override `~/.loreli/` base storage directory |
| `LORELI_TEST_REPO` | tests | GitHub repo for integration tests (`owner/name`) |

Copy `.env.example` from the project root to `.env` for local development. See the root README for the full list.

## Validation

The `validate(raw)` function normalizes raw YAML content:

- Strips unknown keys
- Validates types (strings, numbers, arrays of strings)
- Returns only known, valid fields

Invalid values are silently discarded, allowing partial `loreli.yml` files to work correctly.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| `loreli.yml` missing | `load()` returns `false`, defaults apply |
| Malformed YAML | `load()` returns `false`, defaults apply |
| Invalid type in config | `validate()` strips the key, default applies |
| Unknown keys in YAML | Silently ignored |
