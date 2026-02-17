# E2E Acceptance Tests

End-to-end acceptance tests that validate the full autonomous Loreli workflow — from planning through merge — using real AI agents, real GitHub, and the real reactor loop.

**Every failure is a bug in the system — not in the test.**

## Prerequisites

- `GITHUB_TOKEN` — a personal access token with repo and discussion scope
- `claude` on PATH (Anthropic CLI) — used for planner agents
- `codex` on PATH (OpenAI CLI) — used for action agents
- `tmux` installed — agent panes run inside tmux sessions
- A dedicated test repository (default: `akazemier-godaddy/loreli-agents`)
- GitHub Discussions enabled on the test repo with a "Loreli" category

Override the test repository via `LORELI_TEST_REPO` environment variable.

## How to Run

```sh
pnpm e2e
```

This runs `scripts/clean-test-repo.js` first to ensure a clean GitHub state (closes stale issues/PRs, deletes leftover branches, clears discussions), then executes the E2E test suite.

The test suite is **completely isolated** from the unit/integration tests (`pnpm test`). It is never run as part of the normal test pipeline.

## Scenarios

### Test 1: Full Autonomous Workflow

A hexadecimal code-golf challenge is submitted as a planning objective:

1. **Bootstrap** — initialize the test repo with default config
2. **Plan** — planner agent creates a discussion in the Loreli category
3. **Review** — antagonist reviewer applies `loreli:approved` or `loreli:changes-requested` label
4. **Revise** (if needed) — planner addresses feedback, reviewer re-reviews
5. **Promote** — reactor converts approved discussion to a GitHub issue, closes discussion
6. **Claim** — action agent claims the issue via comment
7. **Work** — action agent implements the solution, opens a PR
8. **PR Review** — antagonist reviewer provides feedback or approves the PR
9. **Merge** — reactor detects approval and merges the PR automatically
10. **Close** — GitHub auto-closes the linked issue after merge
11. **Cleanup** — stall detection shuts down idle agents

### Test 2: Human-Created Issue

Simulates a human creating an issue directly (bypassing the planner). The issue instructs the agent to remove the `code-golf/` folder created by Test 1:

1. **Create issue** — the test creates an issue via the hub (simulating a human)
2. **Claim** through **Cleanup** — same autonomous cycle as Test 1

### Patrol Test: Reactive Auto-Spawn

Validates that bootstrap alone is sufficient to start the full work cycle — no `add_agent` or `start_work` calls. A `loreli`-labeled issue is created (simulating a human on github.com), and the reactor auto-spawns an agent to claim it:

1. **Bootstrap** — initialize the test repo (reactor starts automatically)
2. **Create issue** — a `loreli`-labeled issue is created via the hub
3. **Auto-spawn** — reactor detects unclaimed issue, spawns an action agent
4. **Claim** through **Cleanup** — same autonomous cycle as the workflow tests

```sh
node --test e2e/patrol.test.js
```

## Architecture

The tests exercise the full MCP tool chain via `InMemoryTransport`. The test acts as an MCP client, calling tools exactly as Cursor or Claude Code would. After initiating workflows, the test **only observes** via GitHub polling — it never makes API calls that simulate agent behavior.

```
┌──────────┐     MCP tools      ┌──────────┐
│  E2E     │ ──────────────────> │  Loreli  │
│  Test    │ <── results ─────── │  Server  │
└──────────┘                     └────┬─────┘
     │                                │
     │ poll (observe only)            │ dispatch / reactor
     │                                │
     ▼                                ▼
┌──────────┐                     ┌──────────┐
│  GitHub  │ <── real agents ──> │  tmux    │
│  API     │                     │  panes   │
└──────────┘                     └──────────┘
```

## Configuration

The system runs on **default configuration only** (`packages/config/src/defaults.js`):

- `watch.interval`: 60s (reactor tick)
- `timeouts.stall`: 10min (idle agent detection)
- `merge.hitl`: false (no HITL)

No config tuning is applied. If the defaults cannot sustain the workflow, that is a bug.

## Expected Duration

~60–90 minutes total, driven by:

- 60s reactor tick interval (promote, scan, forward, land cycles)
- Real AI agent execution time (planning, coding, reviewing)
- Discussion review cycle (revise/review iterations before approval)
- 10min stall timeout (agent cleanup after work completion)

## Live Monitor

A real-time event-driven monitor that surfaces lifecycle events and test results as they happen — no blind polling.

```sh
# Auto-detect a running E2E test
node e2e/monitor.js

# Watch a specific terminal file
node e2e/monitor.js /path/to/terminal.txt
```

The monitor watches two sources concurrently:

- **`~/.loreli/loreli.log`** — filters for lifecycle events (spawns, kills, tick starts, dispatches, merges, errors) and formats them with timestamps and color-coded severity.
- **Terminal output** — captures test pass/fail lines and summary statistics. Exits automatically when the `exit_code` footer appears.

Auto-detection scans the Cursor terminals directory for a running `e2e/workflow.test.js` process. If multiple E2E runs exist, pass the terminal file path explicitly.

## Troubleshooting

- **Live monitor**: `node e2e/monitor.js` — event-driven test and log watcher (recommended)
- **Loreli log**: `~/.loreli/loreli.log` — structured logs for all orchestration events
- **tmux panes**: `tmux list-panes -a -F '#{session_name} #{pane_id} #{pane_current_command}'` — check agent pane status
- **Launcher scripts**: each backend writes a `.loreli-launch-*.sh` script in its cwd — verify env exports and command flags
- **GitHub API**: check the test repo's issues, PRs, and discussions directly for agent activity
