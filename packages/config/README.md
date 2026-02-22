# loreli/config

Centralized configuration for Loreli. Reads `loreli.yml` from target repositories, merges with start parameters and environment variables, and provides typed defaults for every configurable value in the system.

## How It Works

```mermaid
flowchart TD
  BP["Start Params"] --> Merge["Config.merge()"]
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

1. **Start tool params** -- explicit per-invocation overrides via `config.merge()`
2. **`loreli.yml`** -- repo-level config read via `hub.read()` during `config.load()`
3. **Environment variables** -- shell env and `.env` file (via `loadEnv()`)
4. **Built-in defaults** -- hardcoded in `defaults.js`

## API Reference

### `new Config()`

Creates a config instance with empty layers. All `get()` calls return built-in defaults until `load()` or `merge()` is called.

### `config.load(hub, repo)` -> `Promise<boolean>`

Read `loreli.yml` from the target repo root via `hub.read()`. Returns `true` if the file was found, `false` otherwise. When the file is missing, defaults apply gracefully.

The following example demonstrates loading config from a repo, which is the first step in start:

```js
import { Config } from 'loreli/config';

const config = new Config();
const found = await config.load(hub, 'owner/repo');
// found === true if loreli.yml exists
```

### `config.merge(overrides)`

Apply a plain object on top of all other layers. Nested objects are shallow-merged one level deep. Values are validated through the schema -- invalid types are silently discarded.

The following example shows how start params override file-level config:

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

Whether `loreli.yml` was found during the last `load()` call. Used by start to decide if the file needs scaffolding.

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

This file lives in the **target repository** root (the repo agents work on). It is scaffolded by start if absent.

```yaml
# loreli.yml — repo-level orchestration config

# --- Identity ---
theme: transformers          # string or list: transformers | pokemon | marvel | digimon
# theme:                     # use a list to randomize per work item:
#   - transformers
#   - pokemon
#   - marvel

# --- Merge / HITL ---
reviewers: []                # GitHub usernames; empty = auto-merge
merge:
  method: squash             # squash | merge | rebase
  hitl: false                # false = auto-merge, true = human reviewers (inferred from reviewers if omitted)
  base: loreli               # agents PR against this branch, not main

# --- PR quality gates ---
pr:
  validation:
    command: npm test        # default pre-PR validation command; PR creation is blocked on non-zero exit
  selfReview:
    enabled: true            # default: pr/create requires preview call + confirm=true call

# --- Agent defaults ---
model: balanced              # fast | balanced | powerful | exact model string

# --- Agent security ---
agents:
  disallowedTools:           # Commands agents are forbidden from executing
    - gh                     # Blocks gh CLI (bypasses MCP guardrails)
    - curl                   # Blocks curl (direct API calls bypass stamping)

# --- Backend model overrides ---
# Override model IDs per backend/tier/provider. See agent README for defaults.
# backends:
#   claude:
#     models:
#       fast:
#         anthropic: claude-haiku-4-5-20251001
#       balanced:
#         anthropic: claude-sonnet-4-5-20250929
#       powerful:
#         anthropic: claude-opus-4-5-20251101
#     env:
#       ANTHROPIC_BASE_URL: https://your-proxy.example.com/v1
#   codex:
#     models:
#       fast:
#         openai: gpt-5-mini
#       balanced:
#         openai: gpt-5.1-codex
#       powerful:
#         openai: gpt-5.2-pro
#     env:
#       OPENAI_BASE_URL: https://your-proxy.example.com/v1

# --- Scaling ---
scaling:
  maxAgents: 8               # global cap across all roles
  maxPerRole:
    action: 3
    reviewer: 2
    risk: 3
    planner: 1
  maxPerTick: 2              # max new agents per reactor tick
  cooldown: 30s              # minimum time between spawns for the same role

# --- Timeouts (ms) ---
timeouts:
  stall: 600000              # 10 min — agent stall detection
  shutdown: 60000            # 1 min — graceful shutdown before force kill
  poll: 2000                 # poll interval during shutdown

# --- Proof of Life ---
proofOfLife:
  timeout: 5m                  # how long to wait for alive response before evicting foreign claims

# --- Cleanup ---
cleanup:
  retention: 12h               # prune sessions older than this
  autoprune: true              # run at start

# --- Logging ---
log:
  level: info                # error | warn | info | debug | trace
  maxSize: 10485760          # 10 MB per log file
  maxFiles: 3                # rotation file count

# --- Custom Prompt Extensions ---
prompts:
  action: .loreli/action.md    # custom prompt for action agents (relative to repo root)
  reviewer: .loreli/review.md  # custom prompt for reviewer agents
  planner: .loreli/planner.md  # custom prompt for planner agents
  risk: .loreli/risk.md        # custom prompt for risk agents

# --- Tmux ---
tmux:
  session: loreli            # tmux session name
  capture: 500               # history lines for pane capture
```

## Configurable Base Branch

By default agents create pull requests against `main`. The `merge.base` setting redirects all agent work to a dedicated branch, keeping `main` untouched until a human is ready to promote.

### Why

Agents run autonomously — often overnight or in batch. Pointing them at a dedicated branch (e.g. `loreli`) creates a natural safety boundary: agent-produced PRs merge into `loreli`, and a single human-reviewed PR promotes the batch from `loreli` into `main`. This prevents unreviewed agent code from landing on `main` directly.

### How to Enable

Set `merge.base` in the target repository's `loreli.yml`:

```yaml
merge:
  base: loreli
```

The scaffolding template (`loreli.yml` generated by start) already defaults to `loreli`. Repositories that omit `merge.base` or set it to `main` retain the current behavior — agents PR directly against `main`.

### What It Affects

The setting flows through every system boundary that references a base branch:

| System | Behavior |
|--------|----------|
| **Workspace reset** (`reset()`) | Agent workspaces are force-recreated from `origin/<base>` instead of `origin/main` when recycling between issues. The base ref is explicitly fetched since agent clones use `--single-branch`. |
| **PR creation** (`pr` tool) | PRs opened by action agents target `<base>` instead of `main`. The base is resolved from config and can be overridden per-call via the `base` argument. |
| **Relay auto-PR** (action workflow) | When the action workflow auto-creates a PR on behalf of a dormant agent, it uses the configured base. |
| **Review checkout** (`checkout()`) | Reviewer workspaces sync the configured base branch alongside the PR head so diffs are computed against the correct parent. |
| **Re-review dispatch** (review workflow) | Re-review prompts include the configured base in PR metadata so reviewers evaluate against the correct target. |

### Resolution Order

`merge.base` follows the standard config resolution chain:

1. **Start params** — `config.merge({ merge: { base: 'develop' } })`
2. **`loreli.yml`** — `merge.base: loreli`
3. **Built-in default** — `main`

Every call site uses `cfg?.get?.('merge.base') ?? 'main'` as the resolution pattern, ensuring the system degrades gracefully when config is unavailable.

### Workflow

The intended workflow with `merge.base: loreli`:

```
main ──────────────────────────────────────── human review ──▶ main
  │                                                  ▲
  └──▶ loreli ──▶ agent PRs merge here ──────────────┘
         │            ▲         ▲
         ├── agent-0/issue-1 ───┘         (auto-merge)
         └── agent-1/issue-2 ───┘         (auto-merge)
```

Agents branch from `loreli`, open PRs against `loreli`, and their work is auto-merged (or HITL-reviewed) into `loreli`. A separate human-created PR from `loreli → main` rolls up all agent work for final review.

## PR Quality Gates

`pr` config controls pre-PR quality enforcement in the `pr` MCP tool (`action: create`).

```yaml
pr:
  validation:
    command: npm test
  selfReview:
    enabled: true
```

- `pr.validation.command`: defaults to `npm test` and runs in the action agent workspace before PR creation. Non-zero exit blocks `pr/create` and returns command output.
- `pr.selfReview.enabled`: defaults to `true` and switches `pr/create` into a two-step flow. First call returns a diff/stat preview. Second call must pass `confirm: true` to proceed.

## Built-in Defaults

Every configurable value has a default in `defaults.js`. These are the lowest-priority layer and apply when no other layer provides a value:

| Key | Default | Description |
|-----|---------|-------------|
| `theme` | `transformers` | Agent naming theme (`string` or `string[]` for random per work item) |
| `reviewers` | `[]` | Human reviewers (empty = auto-merge) |
| `model` | `balanced` | Default model alias |
| `backends.claude.models.fast.anthropic` | `claude-haiku-4-5-20251001` | Claude fast tier |
| `backends.claude.models.balanced.anthropic` | `claude-sonnet-4-5-20250929` | Claude balanced tier |
| `backends.claude.models.powerful.anthropic` | `claude-opus-4-5-20251101` | Claude powerful tier |
| `backends.codex.models.fast.openai` | `gpt-5-mini` | Codex fast tier |
| `backends.codex.models.balanced.openai` | `gpt-5.1-codex` | Codex balanced tier |
| `backends.codex.models.powerful.openai` | `gpt-5.2-pro` | Codex powerful tier |
| `backends.cursor.models.fast.anthropic` | `sonnet-4.5` | Cursor fast anthropic |
| `backends.cursor.models.balanced.anthropic` | `sonnet-4.5-thinking` | Cursor balanced anthropic |
| `backends.cursor.models.powerful.anthropic` | `opus-4.6-thinking` | Cursor powerful anthropic |
| `backends.{name}.env` | *(none)* | Backend-specific env var overrides (flat string map) |
| `agents.disallowedTools` | `['gh', 'curl']` | Commands agents cannot execute |
| `scaling.maxAgents` | `8` | Global cap — max agents across all roles |
| `scaling.maxPerRole.action` | `3` | Max action agents |
| `scaling.maxPerRole.reviewer` | `2` | Max reviewer agents |
| `scaling.maxPerRole.risk` | `3` | Max risk agents |
| `scaling.maxPerRole.planner` | `1` | Max planner agents |
| `scaling.maxPerTick` | `2` | Max new agents spawned per reactor tick |
| `scaling.cooldown` | `30000` | Min time between spawns for same role (ms) |
| `merge.method` | `squash` | PR merge method |
| `merge.hitl` | `false` | HITL mode: `false` = auto-merge, `true` = human reviewers |
| `merge.base` | `main` | Default PR base branch (scaffolding template sets `loreli` for safety — agents work on a dedicated branch, not main) |
| `pr.validation.command` | `npm test` | Default shell command run before `pr/create`; non-zero exit blocks PR creation |
| `pr.selfReview.enabled` | `true` | Require two-step self-review flow (`create` preview, then `create` with `confirm=true`) before PR creation |
| `timeouts.stall` | `600000` | Agent stall detection (ms) |
| `timeouts.shutdown` | `60000` | Graceful shutdown timeout (ms) |
| `timeouts.poll` | `2000` | Poll interval (ms) |
| `log.level` | `info` | Console log level |
| `log.maxSize` | `10485760` | Max log file size (bytes) |
| `log.maxFiles` | `3` | Rotated log file count |
| `proofOfLife.timeout` | `300000` | Proof-of-life response timeout (ms, default 5m) |
| `cleanup.retention` | `43200000` | Prune sessions older than this (ms, default 12h) |
| `cleanup.autoprune` | `true` | Run prune at start |
| `prompts.action` | `undefined` | Custom prompt file for action agents (relative to repo root) |
| `prompts.reviewer` | `undefined` | Custom prompt file for reviewer agents (relative to repo root) |
| `prompts.planner` | `undefined` | Custom prompt file for planner agents (relative to repo root) |
| `prompts.risk` | `undefined` | Custom prompt file for risk agents (relative to repo root) |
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

## Backend Environment Variables

Each backend can declare environment variable overrides in `loreli.yml` under `backends.{name}.env`. These are exported in launcher scripts before spawning the CLI agent in tmux.

At runtime, the agent package's `models.env()` function merges two layers:

1. **Inherited** — `process.env` vars matching the backend's known prefixes are collected automatically
2. **Config overrides** — `backends.{name}.env` from `loreli.yml` or `config.merge()` take precedence on key collision

| Backend | Inherited Prefixes |
|---------|-------------------|
| `claude` | `ANTHROPIC_*`, `CLAUDE_*` |
| `codex` | `OPENAI_*`, `CODEX_*` |
| `cursor` | `ANTHROPIC_*`, `OPENAI_*`, `CLAUDE_*`, `CURSOR_*` |

This means critical variables like `ANTHROPIC_BASE_URL` (proxy URL), `ANTHROPIC_AUTH_TOKEN`, and `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` are forwarded from the orchestrator's environment into tmux-spawned agents without explicit config — but can be overridden in `loreli.yml` when needed:

```yaml
backends:
  claude:
    env:
      ANTHROPIC_BASE_URL: https://your-proxy.example.com/v1
  codex:
    env:
      OPENAI_BASE_URL: https://your-proxy.example.com/v1
```

The `env` section is a flat string-to-string map. Non-string values and empty objects are silently discarded by schema validation.

## Tool Blocking

Agents can bypass Loreli's MCP guardrails (stamping, role guards, label enforcement) by using raw CLI tools like `gh` or `curl` to interact with GitHub directly. The `agents.disallowedTools` config prevents this by blocking specified commands across all CLI backends.

### How It Works

The deny list is enforced through each backend's native mechanism:

| Backend | Enforcement | Source |
|---------|-------------|--------|
| Claude Code | `--disallowedTools` CLI flag + `PreToolUse` hooks | [Hooks guide](https://code.claude.com/docs/en/hooks-guide) |
| Cursor Agent | `beforeShellExecution` hooks (`.cursor/hooks.json`) | [Cursor hooks](https://cursor.com/docs/agent/hooks) |
| Codex CLI | `rules.prefix_rules` via `-c` flags | [Codex config](https://developers.openai.com/codex/config-reference) |

When `prepare()` scaffolds an agent workspace with a non-empty deny list, it creates/updates three enforcement files:

- **`.loreli/deny.sh`** — Common deny script used by both Claude and Cursor hooks. Reads JSON from stdin, extracts the command, and exits with code 2 (block) if the first token matches a denied command. Exit code 2 is the universal block signal recognized by both Claude Code and Cursor Agent. Always overwritten when the deny list changes.
- **`.claude/settings.local.json`** — Claude Code project hooks config referencing `deny.sh` for `PreToolUse` events on Bash tools. **Merged** into existing file — user-defined hooks and non-hook settings (e.g. `permissions`) are preserved.
- **`.cursor/hooks.json`** — Cursor Agent hooks config referencing `deny.sh` for `beforeShellExecution` events with a regex matcher. **Merged** into existing file — user-defined hooks are preserved.

Loreli's hook entry is identified by its reference to `deny.sh` in the command string. On subsequent runs, the existing Loreli entry is updated in place (e.g. when the deny list changes) rather than duplicated.

### Customizing the Deny List

Override the default deny list in `loreli.yml`:

```yaml
agents:
  disallowedTools:
    - gh
    - curl
    - wget
```

To disable tool blocking entirely, set an empty array:

```yaml
agents:
  disallowedTools: []
```

## Input Validation (`check`)

The `check` module provides strict validators for tool arguments, preventing invalid inputs before any side effects occur. All validators throw descriptive errors on invalid input and return the validated value on success.

```js
import { check } from 'loreli/config';

check.repo('owner/repo');     // returns 'owner/repo'
check.repo('invalid');         // throws: Invalid repository format

check.name('optimus-0');       // returns 'optimus-0'
check.name('x'.repeat(65));   // throws: Agent name too long

check.role('action');          // returns 'action'
check.role('admin');           // throws: Invalid role

check.theme('transformers');   // returns 'transformers'
check.theme(['pokemon', 'marvel']); // returns ['pokemon', 'marvel']
check.provider('anthropic');   // returns 'anthropic'
check.positive(42, 'PR');      // returns 42
check.positive(-1, 'count');  // throws: count must be a positive number
```

### API

| Function | Rule | Error |
|----------|------|-------|
| `check.repo(str)` | `owner/name` format, alphanumeric + `.` `-` `_` | `Invalid repository format` |
| `check.name(str)` | `[A-Za-z0-9_-]+`, max 64 chars | `Agent name too long` / `Invalid agent name` |
| `check.role(str)` | `planner` \| `action` \| `reviewer` | `Invalid role` |
| `check.theme(str\|str[])` | Valid theme name(s); arrays must be non-empty | `Invalid theme` / `Theme list must not be empty` |
| `check.provider(str)` | `openai` \| `anthropic` \| `cursor-openai` \| `cursor-anthropic` | `Invalid provider` |
| `check.positive(n, label)` | Finite positive number | `{label} must be a positive number` |

All validators follow the pattern: required string → format check → return validated value. `null`, `undefined`, and empty strings are rejected with "required" errors.

## Schema Validation

The `validate(raw)` function normalizes raw YAML content:

- Strips unknown keys
- Validates types (strings, numbers, arrays of strings)
- `theme` accepts both a string and an array of strings (single-element arrays collapse to a string)
- Returns only known, valid fields

Invalid values are silently discarded, allowing partial `loreli.yml` files to work correctly.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| `loreli.yml` missing | `load()` returns `false`, defaults apply |
| Malformed YAML | `load()` returns `false`, defaults apply |
| Invalid type in config | `validate()` strips the key, default applies |
| Unknown keys in YAML | Silently ignored |
