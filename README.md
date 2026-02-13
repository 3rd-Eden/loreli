# Loreli

Agentic team orchestration via GitHub.

Loreli is an MCP server that coordinates AI agents using GitHub's native collaboration primitives — issues for task planning, pull requests for deliverables, comments for communication, and reviews for quality gates. The name combines **Lore** (creating project lore through GitHub artifacts) and **CLI** (exposed as a command-line tool via MCP).

## Architecture

```mermaid
graph TD
  User["User / Parent Agent"] -->|"MCP tools"| Server["loreli/mcp"]
  Server -->|"@mcp-layer/cli"| CLI["loreli CLI"]
  Server -->|"reads"| Config["loreli/config"]
  Config -->|"loreli.yml"| GH
  Server -->|"spawns via tmux"| Claude["Claude Backend"]
  Server -->|"spawns via tmux"| Cursor["Cursor Backend"]
  Server -->|"spawns via tmux"| Codex["Codex Backend"]
  Server -->|"MCP sampling"| Sampling["Sampling Backend"]
  Server -->|"loreli/hub"| GH["GitHub API"]
  Claude -->|"interactive"| GH
  Cursor -->|"interactive, multi-provider"| GH
  Codex -->|"one-shot"| GH
  GH -->|"Projects V2"| Board["Project Board"]
  Board -->|"drafts → issues"| Issues["GitHub Issues"]
  Issues -->|"claim → work → PR"| PR["GitHub PR"]
  PR -->|"review → sign-off"| Main["main branch"]
```

GitHub is the single source of truth. Any machine with a `GITHUB_TOKEN` can participate in orchestration. No local state files, no file locking — just GitHub.

## Packages

| Package | Purpose |
|---------|---------|
| [`loreli/tmux`](packages/tmux/README.md) | Zero-dependency Node.js tmux wrapper with pane-level control |
| [`loreli/log`](packages/log/README.md) | Structured, session-aware logging with per-agent log files |
| [`loreli/identity`](packages/identity/README.md) | Themed agent naming with provider-based yin/yang pairing |
| [`loreli/hub`](packages/hub/README.md) | Provider-agnostic git hosting abstraction (GitHub REST + GraphQL Projects V2) with rate limit tracking and automatic 429 backoff |
| [`loreli/agent`](packages/agent/README.md) | Agent lifecycle, pluggable backends (Claude, Cursor, Codex, Sampling), session persistence |
| [`loreli/config`](packages/config/README.md) | Centralized configuration — reads `loreli.yml` from target repos |
| [`loreli/mcp`](packages/mcp/README.md) | MCP server with orchestration tools, workflow engine, CLI entry |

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

```mermaid
sequenceDiagram
    participant User as User / Parent Agent
    participant L as Loreli MCP
    participant P as Planner Agent
    participant A as Action Agent
    participant R as Review Agent
    participant GH as GitHub

    User->>L: bootstrap(repo)
    L->>GH: discover + scaffold
    User->>L: add_agent(planner) + add_agent(action) + add_agent(reviewer)
    User->>L: start_planning(objective)
    L->>P: Render prompt + spawn
    P->>GH: Create drafts on project board
    Note over P,GH: Plan approved
    L->>GH: Promote drafts → issues
    User->>L: start_work
    L->>A: Assign unclaimed issue
    A->>GH: Claim issue + create PR
    L->>R: Auto-assign as reviewer
    R->>GH: Review PR (adversarial)
    A->>GH: Address feedback
    R->>GH: Approve + sign off
    A->>GH: Sign off
    alt auto-merge
        L->>GH: Merge PR
    else human gate
        L->>GH: Request human review
        L->>L: Kill agents
    end
```

1. **Bootstrap** — Point Loreli at a GitHub repo. It discovers existing files and scaffolds any missing ones (PR template, issue template, `loreli.yml`). This is idempotent — safe to re-run.
2. **Plan** — A planner agent creates draft work items on a GitHub Project board. The planner receives an objective describing what to analyze and plan. A polar-opposite reviewer challenges the plan.
3. **Action** — Action agents claim approved issues (first-comment-wins), create branches, do work, and open PRs.
4. **Review** — Cross-provider reviewers (OpenAI vs Anthropic) review PRs adversarially.
5. **Human Gate** (optional) — If `reviewers` are configured in `loreli.yml`, PRs are handed off to human reviewers after agent approval. Agents are shut down while awaiting human decision.
6. **Merge** — Dual sign-off triggers auto-merge, or human merges manually.

## Agent Backends

Loreli supports multiple agent backends. The `BackendRegistry` auto-discovers which are available at startup.

| Backend | CLI Binary | Provider | Type | Description |
|---------|-----------|----------|------|-------------|
| Claude | `claude` | Anthropic | Interactive | Stays running in tmux, receives messages |
| Cursor | `cursor-agent` | Multi-provider | Interactive | Multi-provider via Cursor's model routing |
| Codex | `codex` | OpenAI | One-shot | Executes task, exits, output relayed |
| Sampling | — | MCP client | API | Fallback: uses MCP sampling API |
| Codex MCP | `codex` | OpenAI | MCP | Uses `codex --mcpserver` mode |
| Copilot | `copilot-cli` | — | Placeholder | Future: when CLI support is available |

When cross-provider review isn't possible (e.g., only `cursor-agent` is available), the system falls back to cross-model or fresh-instance review.

## Configuration

Each target repository can have a `loreli.yml` in its root. If absent, bootstrap scaffolds a default one with all options documented.

```yaml
# loreli.yml — key settings
theme: transformers        # agent naming theme
reviewers: []              # GitHub usernames; empty = auto-merge
merge:
  method: squash           # squash | merge | rebase
  gate: auto               # auto | human
  base: main
model: balanced            # fast | balanced | powerful
labels:
  track: true              # enable provider/model label tracking
  extra: []                # additional labels applied to all loreli items
```

Config values are resolved through four layers (highest priority first):

```mermaid
flowchart LR
  BP["Bootstrap Params"] --> YML["loreli.yml"]
  YML --> ENV["Env Vars"]
  ENV --> DEF["Built-in Defaults"]
```

See [packages/config/README.md](packages/config/README.md) for the full schema and API reference.

## Human Merge Gate

When `reviewers` is non-empty or `merge.gate` is `human`, Loreli activates the human merge gate:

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
    Note over GH: awaiting_human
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

Loreli pairs agents from opposing AI providers for adversarial review. OpenAI agents create work that Anthropic agents review, and vice versa. Themed identities (Transformers, Pokemon, Marvel, Digimon) make agent teams visually distinct.

| Theme | OpenAI (Yang) | Anthropic (Yin) |
|-------|---------------|-----------------|
| Transformers | Autobots | Decepticons |
| Pokemon | Fire types | Water types |
| Marvel | Avengers | X-Men |
| Digimon | Vaccine | Virus |

When cross-provider review isn't possible, the system falls back to cross-model, then fresh-instance review.

## Label Tracking

Every agent-created artifact (issue or PR) gets labeled for tracking and attribution:

| Label | Example | Description |
|-------|---------|-------------|
| `loreli` | `loreli` | Marks all Loreli-managed items |
| `provider:<name>` | `provider:anthropic` | AI provider that created the artifact |
| `model:<name>` | `model:claude-sonnet-4` | Human-readable model name |
| `role:<role>` | `role:action` | Agent role |

Colors are generated deterministically from label names using [text-hex](https://www.npmjs.com/package/text-hex). Model names use display names (e.g. `claude-sonnet-4` instead of `claude-sonnet-4-20250514`).

Bootstrap creates base labels (`loreli`, `role:*`, `provider:*`), and `add_agent` ensures model-specific labels. Set `labels.track: false` in `loreli.yml` to disable label tracking. Use `labels.extra` to add custom labels to all agent artifacts.

## MCP Tools

All tools are visible from first connection:

| Tool | Description |
|------|-------------|
| `bootstrap` | Initialize repo, discover/scaffold files, create project board |
| `environment` | Report tmux, backends, providers, review strategy |
| `add_agent` | Spawn agent with identity, backend, model, role |
| `list_agents` | Show all agents with state |
| `start_planning` | Activate planners with an objective |
| `start_work` | Begin claim-work-review cycle |
| `team_status` | Dashboard of issues, PRs, agents, review loops |
| `escalate` | Signal concern to planner queue |
| `gate` | Hand PR to human reviewers |
| `watch` | Check gated PR for human feedback |
| `health_check` | Check agent health |
| `shutdown_agent` | Graceful shutdown |
| `force_kill` | Emergency termination |

## Environment Variables

Copy `.env.example` to `.env` and fill in the values. Variables set in the shell always take precedence.

| Variable | Required | Description |
|----------|----------|-------------|
| `GITHUB_TOKEN` | Yes | GitHub personal access token with `repo` scope |
| `LORELI_HOME` | No | Override `~/.loreli/` session storage path |
| `LORELI_LOG_LEVEL` | No | Log level: `error`, `warn`, `info` (default), `debug` |
| `LORELI_TEST_REPO` | No | GitHub repo for integration tests (`owner/name` format) |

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
```

## License

MIT
