# loreli/mcp

MCP server for agentic team orchestration via GitHub. Exposes orchestration tools, manages agent lifecycle, and provides a CLI entry point.

## Quick Start

Run this command to start the MCP server over stdio when you want to connect a client directly; the process should stay running and wait for MCP messages.

```bash
loreli mcp
```

Before using the CLI tool commands below, configure an MCP server entry named `loreli` in your client or global config (for example `~/.cursor/mcp.json`, `~/.claude/.mcp.json`, or `~/.codex/config.toml`). This matters because the CLI resolves tool invocations through that server entry, and without it the commands will fail. When configured correctly, you should see the tool list printed and each command should execute successfully.

```bash
loreli tools list
loreli tools start --repo owner/repo
# or rely on repo fallback from loreli.yml / LORELI_REPO
loreli tools start
loreli tools team_status
loreli tools agents --action check
```

All MCP tools are automatically available as CLI commands through `@mcp-layer/cli` once the `loreli` MCP server entry is configured. Run `loreli --help` for the full list.

## API Reference

### `Loreli` Class

The main server class following the uprising start pattern.

```js
import { Loreli } from 'loreli/mcp';

const loreli = new Loreli();
await loreli.start();  // connects stdio transport
```

#### `loreli.loadInstructions()` -> string

Loads the `instructions.md` file that is returned to MCP clients via the protocol's `instructions` field. This gives connected agents context about how Loreli works, its workflow, and review expectations.

#### `loreli.tools(tools)`

Register tool definitions. Each tool is `{ title, description, schema, exec }`.

#### `loreli.prompts(prompts)` / `loreli.resources(resources)`

Register prompt and resource definitions.

#### `loreli.start(transport?)` -> McpServer

Start the server. Defaults to stdio transport.

## MCP Tools

All tools are visible at all times. No progressive disclosure — every tool is available from the first connection.

### Start & Environment

| Tool | Description |
|------|-------------|
| `start` | Initialize orchestration for a target GitHub repo. Accepts `--repo`, or falls back to configured `repo` from `loreli.yml` / `LORELI_REPO`. Validates access, discovers/scaffolds templates, creates project board. Idempotent — safe to re-run. |
| `environment` | Report detected environment: tmux, backends, providers, review strategy. |

### Team Management

| Tool | Description |
|------|-------------|
| `add_agent` | Add an agent. Params: `provider` (`openai`, `anthropic`, `cursor-openai`, `cursor-anthropic`), `role` (`planner`, `action`, `reviewer`), `model`, `theme`. |
| `agents` | Query agent team state. Actions: `list` (show all agents with state, identity, role, and terminal output; optional `lines` param, default 40), `check` (liveness check for one or all agents). |
| `start_planning` | Activate planner agents to analyze the repo and create draft work items. Accepts an `objective` to guide the planner. Uses explicit `repo` argument when provided, otherwise falls back to configured `repo`. |
| `start_work` | Begin action/review cycle. Action agents claim issues, do work, create PRs. Review agents are auto-assigned via yin/yang pairing. Uses explicit `repo` argument when provided, otherwise falls back to configured `repo`. |
| `team_status` | Dashboard: issues, PRs, agent states with terminal snapshots (last 20 lines), review loops, PRs awaiting human review, and GitHub API rate limits. Uses explicit `repo` argument when provided, otherwise falls back to configured `repo`. |

### Agent Tools (Agent-Only)

| Tool | Description |
|------|-------------|
| `plan` | Plan lifecycle management. Actions: `create` (new discussion), `revise` (update after feedback), `verdict` (approve/reject as reviewer), `escalate` (flag process or architecture concerns). |
| `pr` | Pull request lifecycle. Actions: `create` (open PR from branch), `review` (submit adversarial review). |
| `comment` | Post a comment on the agent's current work item. Set `claim: true` to claim an issue, `abandon: true` to abandon. |
| `read` | Read any issue, PR, or discussion by number. |
| `refactor` | Flag a bug, code smell, or tech debt discovered during implementation. Action agents only. Creates a deduplicated Loreli discussion labeled `loreli:refactor` that enters the standard review/promote pipeline. |
| `context` | Resolve code context. Actions: `blame`, `history`, `search`, `patterns`. |
| `environment` | Report detected environment: tmux, backends, providers, review strategy. |

#### `refactor` Tool

Enables [opportunistic refactoring](https://martinfowler.com/bliki/OpportunisticRefactoring.html) — action agents report improvements they discover without leaving their assigned scope.

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `kind` | `string` | yes | Category: `bug`, `refactor`, `smell`, or `debt` |
| `title` | `string` | yes | Concise improvement title |
| `description` | `string` | yes | Problem statement with stable identifiers (function names, class names, error messages) |
| `files` | `string[]` | no | Affected file paths, optionally with line range hints |
| `impact` | `string` | no | `low`, `medium` (default), or `high` |

**File path format:**

File entries accept plain paths or paths with GitHub-style line range hints:

- `src/hub.js` — plain path
- `packages/hub/src/github.js#R40-R50` — path with line range hint (lines 40–50)

Line ranges are advisory hints; they may drift between commits. Always include stable identifiers (function names, error patterns) in the `description`.

**Dedup behavior:**

Before creating a discussion, the tool searches existing issues and `loreli:refactor`-labeled discussions by normalized title. If a match is found, it returns an "Already tracked" reference instead of creating a duplicate. Dedup is best-effort — parallel reports can race.

**Pipeline integration:**

Created discussions enter the existing planner review/revise/promote pipeline. When promoted to issues, the `loreli:refactor` label is carried to the new issue for tracking.

### Human In The Loop (HITL)

| Tool | Description |
|------|-------------|
| `hitl` | Hand off a PR to human reviewers (Human In The Loop). Requests review, assigns users, posts summary comment tagging reviewers. Kills agents to conserve resources. Uses explicit `repo` argument when provided, otherwise falls back to configured `repo`. |
| `watch` | Check an HITL PR for new human feedback. Filters out agent comments. Returns comments posted after the HITL timestamp. Uses explicit `repo` argument when provided, otherwise falls back to configured `repo`. |

### Agent Lifecycle

| Tool | Description |
|------|-------------|
| `stop` | Stop an agent by name. Actions: `shutdown` (graceful, agent finishes current work then exits; escalates to kill after timeout), `kill` (immediate forced termination of tmux pane). |

## Start Repair

Start is an idempotent repair operation. Every invocation discovers which required files exist and scaffolds any that are missing. Safe to re-run.

```mermaid
flowchart TD
  Discover["discover templates via hub.read"] --> Check{"Missing files?"}
  Check -->|yes| Scaffold["scaffold via hub.write"]
  Check -->|no| Load
  Scaffold --> Load["config.load via hub"]
  Load --> Merge["config.merge(args)"]
  Merge --> Session["storage.init(session, config)"]
  Session --> Report["Report: found + scaffolded"]
```

### Required Files

| File | Scaffold Source | Discover Key |
|------|----------------|--------------|
| `.github/pull_request_template.md` | `scaffolding/pull-request.md` | `pr` |
| `.github/ISSUE_TEMPLATE/` | `scaffolding/ISSUE_TEMPLATE/` | `issue` |
| `loreli.yml` | `scaffolding/loreli.yml` | `config` |

## Scaffolding Templates

Default templates for empty repos, read from `scaffolding/`:

- `pull-request.md` — PR template with Summary, Changes, Testing, Issue Reference, Sign-off
- `ISSUE_TEMPLATE/loreli.yml` — Structured issue form mirroring the planner output format: Objective, Acceptance Criteria, Testing Strategy, Scope Boundaries, Dependencies, Estimated Complexity. Auto-applies the `loreli` label so issues enter the dispatch pipeline immediately.
- `ISSUE_TEMPLATE/config.yml` — Issue template configuration (blank issues disabled to ensure all issues use the structured template and receive the `loreli` label)
- `loreli.yml` — Default config with all keys documented via inline comments

Issue templates use the [new YAML-based issue form workflow](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository) instead of the deprecated single-file Markdown format. The template guides authors toward writing agent-actionable prompts with mandatory acceptance criteria and testing strategy, matching the same structure the planner produces.

## Orchestrator

The `Orchestrator` class manages the full lifecycle:

1. **Plan** — Planner creates drafts on project board, reviewer challenges
2. **Promote** — Approved drafts become real issues
3. **Action** — Agents claim issues, create PRs
4. **Review** — Cross-provider adversarial review
5. **HITL** (optional) — Hand off to human reviewers, kill agents
6. **Merge** — Dual sign-off triggers merge (auto), or human merges (HITL)

### Orchestrator Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Init: start
    Init --> Planning: start_planning(objective)
    Planning --> Promoting: drafts approved
    Promoting --> Working: start_work
    Working --> Reviewing: PR opened
    Reviewing --> Working: feedback
    Reviewing --> Gating: dual sign-off
    Gating --> Merged: auto-merge
    Gating --> AwaitingHuman: HITL
    AwaitingHuman --> Merged: human merges
    AwaitingHuman --> Rework: human comments
    Rework --> Reviewing: fresh agent
    Merged --> [*]
```

### Stall Detection (Escalation Tiers)

The orchestrator monitors agents for inactivity with three escalation tiers:

| Tier | Trigger | Action |
|------|---------|--------|
| **Nudge** | 1x `timeouts.stall` | Send a message to the agent asking for status |
| **Warning** | 2x `timeouts.stall` | Post a visible GitHub comment on the agent's claimed issue |
| **Reassign** | 3x `timeouts.stall` | Kill the agent, release all claimed issues, emit event |

When an agent is killed via stall detection (tier 3), its claimed issues are released so `start_work` can re-assign them to a fresh agent.

### Issue Reassignment

When an agent is killed (`stop` action: `kill`) or shut down (`stop` action: `shutdown`), any GitHub issues claimed by that agent are automatically released. This prevents dead agents from blocking work:

1. Scan open issues for the agent's claim comments
2. Post a release comment on each claimed issue
3. Remove agent-specific labels
4. Issue becomes available for re-claim by `start_work`

### Structured Shutdown Protocol

Agent shutdown follows a 3-phase protocol:

1. **Request** — Send a structured shutdown message with a unique `requestId` and optional reason
2. **Poll** — Wait for the agent to acknowledge (exits or transitions to dormant)
3. **Cleanup** — Force stop, release claimed issues, remove from registry

The `requestId` prevents confusion between concurrent shutdown requests. If the agent doesn't acknowledge within the timeout, it is force-stopped.

### Plan Review

When `start_planning` dispatches to planner agents, a reviewer agent (if available) is automatically assigned to adversarially review the resulting drafts. This leverages the yin/yang pairing to get cross-provider plan review before drafts are promoted to issues.

### Human In The Loop (HITL)

```mermaid
sequenceDiagram
    participant Action as ActionAgent
    participant Reviewer as ReviewAgent
    participant GH as GitHub PR
    participant Orch as Orchestrator
    participant Human as Human Reviewer

    Action->>GH: Opens PR
    Reviewer->>GH: Reviews PR
    Action->>GH: Addresses feedback
    Reviewer->>GH: Approves
    Action->>GH: Signs off
    Orch->>Orch: config.get merge.hitl
    alt hitl = false
        Orch->>GH: Merge PR
    else hitl = true
        Orch->>GH: Request review + assign reviewers
        Orch->>GH: Post summary comment @tagging reviewers
        Orch->>Orch: Kill both agents
        Note over GH: awaiting_hitl
        Human->>GH: Merge OR comment
        alt human merges
            Note over GH: Done
        else human comments
            Orch->>Orch: Spawn fresh agent
            Action->>GH: Address feedback + push
            Orch->>GH: Re-request + re-assign
            Orch->>Orch: Kill agent
        end
    end
```

HITL is activated when `loreli.yml` has a non-empty `reviewers` list or `merge.hitl` is set to `true`.

## CLI

The CLI is powered by `@mcp-layer/cli`, which automatically exposes all MCP tools as CLI commands.

```bash
# Start the MCP server (required when used as MCP server)
loreli mcp

# All tools are available as subcommands
loreli tools list
loreli tools start --repo owner/repo
loreli tools add_agent --provider anthropic --role action
loreli tools team_status
loreli tools agents --action check --name optimus-0

# Default (no args) shows help
loreli
```

## Input Validation

All tool handlers validate inputs before any side effects using `check.*` from `loreli/config`:

| Validator | Rule |
|-----------|------|
| `check.repo(str)` | Must match `owner/name` format |
| `check.name(str)` | Alphanumeric + hyphens/underscores, max 64 chars |
| `check.role(str)` | Must be `planner`, `action`, or `reviewer` |
| `check.theme(str)` | Must be one of the supported themes (`transformers`, `pokemon`, `marvel`, `digimon`, `starwars`, `lotr`, `dragonball`, `avatar`, `zelda`) |
| `check.provider(str)` | Must be `openai`, `anthropic`, `cursor-openai`, or `cursor-anthropic` |
| `check.positive(n, label)` | Must be a finite positive number |

Invalid inputs throw immediately with descriptive error messages before any GitHub API calls or state mutations.

## Dynamic Tool Descriptions

After start discovers available backends, the `add_agent` tool description is dynamically updated to list available backends, model aliases, and providers. MCP clients receive a `tools/list_changed` notification so they can refresh the tool list.

## Client Detection

The server identifies the connected MCP client via the standard `initialize` handshake. The `clientInfo` field (name, version) from the handshake is used to build a lightweight `Identity` for stamping tool-originated content. This replaces the previous sampling-based probe which was fragile and optional.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Spawn fails | All steps rolled back in reverse order, identity released, error propagated |
| Agent stalls | Tier 1: nudge, Tier 2: GitHub comment, Tier 3: kill and reassign |
| Shutdown timeout | Force stop after timeout, issues released |
| Agent killed | Issues reassigned, identity released, labels cleaned |
| Invalid tool input | Descriptive error thrown before any side effects |
| No backends found | Clear error with installation guidance |
| Hub unavailable | Tool returns error with guidance |
| No planner agents | `start_planning` returns error |
| No unclaimed issues | `start_work` returns "no unclaimed issues" message |
| tmux missing | `loreli mcp` exits with install instructions |
