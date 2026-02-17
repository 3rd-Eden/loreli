# Loreli

Agentic team orchestration via GitHub.

Loreli is an MCP server that coordinates AI agents using GitHub's native collaboration primitives — issues for tasks, pull requests for deliverables, discussions for plans, comments for communication, and reviews for quality gates. The name combines **Lore** (creating project lore through GitHub artifacts) and **CLI** (exposed as a command-line tool via MCP).

## Architecture

```mermaid
graph TD
  User["User / Parent Agent"] -->|"MCP tools"| Server["loreli/mcp"]
  Server -->|"spawns via tmux"| Claude["Claude Backend"]
  Server -->|"spawns via tmux"| Cursor["Cursor Backend"]
  Server -->|"spawns via tmux"| Codex["Codex Backend"]
  Server -->|"MCP sampling"| Sampling["Sampling Backend"]
  Server --> Orch["loreli/orchestrator"]
  Orch --> Planner["loreli/planner"]
  Orch --> Action["loreli/action"]
  Orch --> Review["loreli/review"]
  Planner -->|"Discussions"| GH["GitHub API"]
  Action -->|"Issues + PRs"| GH
  Review -->|"PR Reviews"| GH
  Server -->|"reads"| Config["loreli/config"]
  Config -->|"loreli.yml"| GH
  Server -->|"loreli/hub"| GH
  Claude -->|"interactive"| GH
  Cursor -->|"interactive, multi-provider"| GH
  Codex -->|"one-shot"| GH
```

GitHub is the single source of truth. Any machine with a `GITHUB_TOKEN` can participate in orchestration. No local state files, no file locking — just GitHub.

## Packages

The monorepo is structured as internal packages exposed via Node.js `exports` (e.g. `import { Tmux } from 'loreli/tmux'`).

### Core

| Package | Purpose |
|---------|---------|
| [`loreli/mcp`](packages/mcp/README.md) | MCP server with orchestration tools, workflow engine, CLI entry |
| [`loreli/orchestrator`](packages/orchestrator/README.md) | Generic agent lifecycle coordination — spawn, shutdown, reactor polling, stall detection |
| [`loreli/config`](packages/config/README.md) | Centralized configuration — reads `loreli.yml` from target repos, merges layers |
| [`loreli/hub`](packages/hub/README.md) | Provider-agnostic git hosting abstraction (GitHub REST + GraphQL) with rate limit tracking and automatic 429 backoff |

### Agent Infrastructure

| Package | Purpose |
|---------|---------|
| [`loreli/agent`](packages/agent/README.md) | Agent lifecycle, pluggable backends (Claude, Cursor, Codex, Sampling), session state machine |
| [`loreli/identity`](packages/identity/README.md) | Themed agent naming with provider-based yin/yang pairing (9 themes) |
| [`loreli/tmux`](packages/tmux/README.md) | Zero-dependency Node.js tmux wrapper with pane-level control |
| [`loreli/workspace`](packages/workspace/README.md) | Agent environment lifecycle — worktrees, MCP config scaffolding, deny hooks, git operations |
| [`loreli/session`](packages/session/README.md) | Persistent session storage for detached agents (`~/.loreli/sessions/`) |
| [`loreli/log`](packages/log/README.md) | Structured, session-aware logging with per-agent log files |

### Role Workflows

| Package | Purpose |
|---------|---------|
| [`loreli/workflow`](packages/workflow/README.md) | Abstract base class for role-specific workflows — reactor, dispatch, prompt rendering |
| [`loreli/planner`](packages/planner/README.md) | Planning workflow — GitHub Discussions, adversarial plan review, revision, promotion to issues |
| [`loreli/action`](packages/action/README.md) | Action workflow — issue claiming, work dispatch, one-shot relay, rework from human feedback |
| [`loreli/review`](packages/review/README.md) | Review workflow — PR scanning, cross-provider review, merge/HITL landing, signoff protocol |

### Utilities

| Package | Purpose |
|---------|---------|
| [`loreli/marker`](packages/marker/README.md) | Machine-readable HTML comment markers for GitHub content (`<!-- loreli:TYPE key="value" -->`) |
| [`loreli/test-utils`](packages/test-utils/README.md) | Shared integration test infrastructure — skip guards, cleanup, agent helpers |

## Quick Start

```bash
# Prerequisites
node --version  # >= 24
tmux -V         # any recent version
echo $GITHUB_TOKEN  # must be set

# Install
npm install -g loreli

# Start the MCP server (stdio transport)
loreli mcp

# List available tools
loreli tools list

# Call a tool directly from the CLI
loreli tools bootstrap --repo owner/repo
loreli tools team_status
```

## MCP Setup

Add Loreli to your IDE or MCP client by adding an entry to your `.mcp.json` (Cursor, VS Code) or `claude_desktop_config.json` (Claude Desktop):

```json
{
  "mcpServers": {
    "loreli": {
      "command": "npx",
      "args": ["loreli", "mcp"],
      "env": {
        "GITHUB_TOKEN": "ghp_..."
      }
    }
  }
}
```

`GITHUB_TOKEN` is required — it needs `repo` scope for full orchestration access. The `npx loreli mcp` command starts the MCP server with stdio transport, which the IDE connects to automatically.

This config works with any MCP-compatible client: Cursor, VS Code, Claude Desktop, Windsurf, and others.

## Agent Workflow

Bootstrap starts the reactor loop automatically. Once bootstrapped, the system is fully reactive — agents are spawned on demand when work appears on GitHub and reaped when idle. Any machine running a Loreli MCP is part of the distributed system.

```mermaid
sequenceDiagram
    participant User as User / Parent Agent
    participant L as Loreli MCP
    participant Orch as Orchestrator
    participant A as Action Agent
    participant R as Review Agent
    participant GH as GitHub

    User->>L: bootstrap(repo)
    L->>GH: discover + scaffold
    Note over Orch: Reactor starts (60s tick)
    User->>GH: Create issue with loreli label
    Note over Orch: Tick detects unclaimed issue
    Orch->>A: Auto-spawn action agent
    A->>GH: Claim issue + create PR
    Orch->>R: Auto-spawn opposing reviewer
    R->>GH: Review PR (adversarial)
    A->>GH: Address feedback
    R->>GH: Approve + sign off
    A->>GH: Sign off
    alt auto-merge
        Orch->>GH: Merge PR
    else HITL
        L->>GH: Request human review
        Orch->>Orch: Kill agents
    end
    Note over Orch: Reap idle agents
    Note over Orch: Next tick — repeat
```

1. **Bootstrap** — Point Loreli at a GitHub repo. It discovers existing files, scaffolds any missing ones, and starts the reactor loop. This is idempotent — safe to re-run. Starting the MCP means joining the distributed system.
2. **Reactive dispatch** — The reactor tick (every 60s) checks for unclaimed `loreli`-labeled issues. When work is found and no agents are available, an action agent is auto-spawned. Humans or agents can call `add_agent` for additional capacity.
3. **Action** — Action agents claim issues (first-comment-wins), create git worktree branches, implement work, and open PRs. One-shot backends (Codex) have output relayed via the orchestrator.
4. **Review** — Cross-provider reviewers (OpenAI vs Anthropic) are auto-enlisted when PRs appear. Feedback loops iterate until dual sign-off is reached.
5. **Human In The Loop (HITL)** (optional) — If `reviewers` are configured in `loreli.yml`, PRs are handed off to human reviewers after agent approval. Agents are shut down while awaiting human decision.
6. **Merge** — Dual sign-off triggers auto-merge, or human merges manually.
7. **Reap** — When no open issues or PRs remain, idle agents are killed. The cycle repeats on the next tick if new work arrives.

**Planning** is an explicit step — call `start_planning(objective)` with planner agents to create plan discussions. Plans are reviewed, revised, and promoted to issues, which then enter the reactive dispatch loop above.

## Agent Backends

Loreli supports multiple agent backends. The `BackendRegistry` auto-discovers which are available at startup.

| Backend | CLI Binary | Provider | Type | Description |
|---------|-----------|----------|------|-------------|
| Claude | `claude` | Anthropic | Interactive | Stays running in tmux, receives messages |
| Cursor | `cursor-agent` | Multi-provider | Interactive | Multi-provider via Cursor's model routing |
| Codex | `codex` | OpenAI | One-shot | Executes task, exits, output relayed |
| Codex MCP | `codex` | OpenAI | MCP | Uses `codex --mcpserver` mode |
| Sampling | — | MCP client | API | Fallback: uses MCP sampling API |

When cross-provider review isn't possible (e.g., only `cursor-agent` is available), the system falls back to cross-model or fresh-instance review.

## Configuration

Each target repository can have a `loreli.yml` in its root. If absent, bootstrap scaffolds a default one with all options documented.

```yaml
# loreli.yml — key settings
theme: transformers        # string or list of themes (randomized per work item)
# theme:                   # use a list to randomize:
#   - transformers
#   - pokemon
#   - marvel
reviewers: []              # GitHub usernames; empty = auto-merge
merge:
  method: squash           # squash | merge | rebase
  hitl: false              # false = auto-merge, true = human reviewers
  base: main
model: balanced            # fast | balanced | powerful
labels:
  track: true              # enable provider/model label tracking
  extra: []                # additional labels applied to all loreli items
timeouts:
  stall: "10m"             # human-readable before agent is considered stalled
  shutdown: "1m"            # graceful shutdown before kill
  poll: "2s"               # orchestrator poll interval
watch:
  interval: "60s"          # reactor tick interval
  maxRounds: 7             # max review rounds before escalation
trace:
  enabled: true            # include agent trace blocks in PR bodies/reviews
  includeOutput: true      # include captured terminal output in trace
  maxOutputChars: 8000     # truncate output beyond this limit
agents:
  disallowedTools:         # CLI tools denied in agent workspaces
    - gh
    - curl
```

Config values are resolved through four layers (highest priority first):

```mermaid
flowchart LR
  BP["Bootstrap Params"] --> YML["loreli.yml"]
  YML --> ENV["Env Vars"]
  ENV --> DEF["Built-in Defaults"]
```

See [packages/config/README.md](packages/config/README.md) for the full schema and API reference.

## Human In The Loop (HITL)

When `reviewers` is non-empty or `merge.hitl` is `true`, Loreli activates Human In The Loop (HITL). Loreli intentionally diverges from the [Harness Engineering article](https://openai.com/index/harness-engineering/)'s non-blocking philosophy: HITL provides a configurable safety net for teams that want human approval before merge, while `hitl: false` enables fully autonomous agent merges when confidence is high.

```mermaid
sequenceDiagram
    participant Agents as Agent Team
    participant GH as GitHub PR
    participant Orch as Orchestrator
    participant Human as Human Reviewer

    Agents->>GH: Open PR + review + approve
    Orch->>GH: Request review + assign humans
    Orch->>GH: Post summary @tagging reviewers
    Orch->>Orch: Kill agents
    Note over GH: awaiting_hitl
    Human->>GH: Merge OR comment
    alt human merges
        Note over GH: Done
    else human comments
        Orch->>Orch: Spawn fresh agent
        Agents->>GH: Address feedback
        Orch->>GH: Re-request review
    end
```

## Yin/Yang Review

Loreli pairs agents from opposing AI providers for adversarial review. OpenAI agents create work that Anthropic agents review, and vice versa. Themed identities make agent teams visually distinct — each theme has a yang faction (mapped to OpenAI) and a yin faction (mapped to Anthropic).

| Theme | Yang (OpenAI) | Yin (Anthropic) |
|-------|---------------|-----------------|
| Transformers | Autobots | Decepticons |
| Pokemon | Fire types | Water types |
| Marvel | Avengers | X-Men |
| Digimon | Vaccine | Virus |
| Star Wars | Jedi | Sith |
| Lord of the Rings | Fellowship | Mordor |
| Dragon Ball | Z Fighters | Villains |
| Avatar | Benders | Fire Nation |
| Zelda | Hyrule | Shadow |

When `theme` is set to a list of themes in `loreli.yml`, Loreli picks one at random for each work item. All agents within that work item (action + reviewer, planner + reviewer) share the same theme so antagonist pairs remain coherent -- Autobots always face Decepticons, never Team Rocket.

When cross-provider review isn't possible, the system falls back to cross-model, then fresh-instance review.

## Label Tracking

Every agent-created artifact (issue, PR, or discussion) gets labeled for tracking and attribution:

| Label | Example | Description |
|-------|---------|-------------|
| `loreli` | `loreli` | Marks all Loreli-managed items |
| `loreli:<provider>` | `loreli:anthropic` | AI provider that created the artifact |
| `model:<name>` | `model:claude-sonnet-4` | Human-readable model name |
| `loreli:<role>` | `loreli:action` | Agent role |
| `loreli:approved` | `loreli:approved` | Plan or PR approved |
| `loreli:changes-requested` | `loreli:changes-requested` | Revision required |

Bootstrap creates base labels (`loreli`, `loreli:planner`, `loreli:action`, `loreli:reviewer`, etc.), and `add_agent` ensures model-specific labels exist. Set `labels.track: false` in `loreli.yml` to disable label tracking. Use `labels.extra` to add custom labels to all agent artifacts.

## Machine-Readable Markers

Loreli uses HTML comment markers (`<!-- loreli:TYPE key="value" -->`) to embed machine-readable metadata in GitHub content without affecting the visible presentation. Marker types include `claim`, `signoff`, `release`, `gate`, `agent`, `signature`, `review-event`, and `trace`/`trace-end`. This decouples workflow state from human-visible text — markers survive edits to the visible body and are used by the orchestrator to detect claims, sign-offs, and HITL transitions. The `trace` paired markers wrap collapsible agent reasoning and output blocks in PR bodies — visible to humans on GitHub but automatically stripped before reaching reviewer prompts or the `read` tool. See [packages/marker/README.md](packages/marker/README.md) for the full API.

## MCP Tools

### Orchestration Tools (called by the user or parent agent)

| Tool | Description |
|------|-------------|
| `bootstrap` | Initialize repo — discover/scaffold files, MCP configs, labels, load config, create session |
| `environment` | Report tmux, backends, providers, review strategy |
| `add_agent` | Spawn agent with identity, backend, model, role |
| `agents` | Query agent team — `list` all agents or `check` health of one/all |
| `start_planning` | Activate planners with an objective, start reactor |
| `start_work` | Begin claim-work-review cycle |
| `team_status` | Dashboard of issues, PRs, agents, review loops, rate limits |
| `hitl` | Hand PR to human reviewers (Human In The Loop), shut down agents |
| `watch` | Check HITL PR for human feedback |
| `stop` | Stop an agent — `shutdown` (graceful) or `kill` (forced) |

### Agent Tools (called by spawned agents via their MCP connection)

These tools are called by agents running in tmux panes via their `.mcp.json` connection back to Loreli. All context (repo, identity, role, task) is resolved from the agent's session — zero identifier parameters, eliminating hallucination vectors.

| Tool | Description |
|------|-------------|
| `plan` | Manage plan discussions — `create`, `revise`, `verdict`, `escalate` |
| `pr` | Manage pull requests — `create` (with auto-commit/push + trace), `review` (with trace). Agents include `reasoning` to document their approach; terminal output and token usage are captured automatically. |
| `comment` | Post comments on current work item, or `claim` an issue |
| `read` | Read any issue, PR, or discussion by number with optional comments |

## Environment Variables

Copy `.env.example` to `.env` and fill in the values. Variables set in the shell always take precedence.

| Variable | Required | Description |
|----------|----------|-------------|
| `GITHUB_TOKEN` | Yes | GitHub personal access token with `repo` scope |
| `LORELI_HOME` | No | Override `~/.loreli/` session storage path |
| `LORELI_LOG_LEVEL` | No | Log level: `error`, `warn`, `info` (default), `debug` |
| `LORELI_TEST_REPO` | No | GitHub repo for integration tests (`owner/name` format) |
| `LORELI_SESSION` | No | Set automatically for agent MCP servers — session ID |
| `LORELI_AGENT` | No | Set automatically for agent MCP servers — agent name |
| `LORELI_REPO` | No | Set automatically for agent MCP servers — target repo |

See [packages/config/README.md](packages/config/README.md) for the full env-to-config mapping and `loadEnv()` API.

## Development

```bash
# Setup
cp .env.example .env   # then fill in GITHUB_TOKEN
pnpm install

# Run tests (includes --experimental-test-coverage)
pnpm test

# Run a specific package's tests
node --test packages/tmux/test/index.test.js

# Run end-to-end tests (requires LORELI_TEST_REPO)
pnpm e2e
```

## License

MIT
