# E2E Acceptance Tests

End-to-end acceptance tests validate the full autonomous Loreli workflow using real AI agents, real GitHub, and the real reactor loop.

Every failure is treated as a system bug, not a test bug.

## Prerequisites

- `GITHUB_TOKEN` with repo + discussion scope.
- `tmux` installed.
- `LORELI_TEST_REPO` set to a dedicated test repository (`owner/name`).
- GitHub Discussions enabled on the test repo with a `Loreli` category.
- At least one agent backend CLI on `PATH` (`claude`, `codex`, or `cursor-agent`).

## Topology Guards

Suite topology compatibility is enforced inside `e2e/shared/helpers.js` via `skipForTopology(expected)`.

Each suite performs runtime detection through `BackendRegistry.discover()`, maps providers to yin/yang sides, and skips itself when the current environment does not match:

- single suite expects exactly one detected side
- multi suites expect two or more detected sides
- if no backends are detected, suites are skipped with a clear prerequisites reason

## Commands

The standard command runs cleanup, then executes both directories. Topology guards skip incompatible suites automatically:

```sh
pnpm e2e
```

Use this command to run only the single-provider suite file. If topology is not single-side, the suite self-skips:

```sh
pnpm e2e:single
```

Use this command to run only multi-provider suite files. If topology is not multi-side, suites self-skip:

```sh
pnpm e2e:multi
```

## Folder Layout

```text
e2e/
  monitor.js
  shared/
    helpers.js
  single/
    full-workflow.test.js
  multi/
    workflow.test.js
    patrol.test.js
```

## Scenarios

### Single Suite: `single/full-workflow.test.js`

Validates a full autonomous loop (plan -> review -> promote -> claim -> PR -> approval -> merge -> close) in a single-side environment. This ensures Loreli can operate end-to-end when only one provider side is available.

### Multi Suite: `multi/workflow.test.js`

Validates the full autonomous multi-side workflow with adversarial behavior preserved.

### Multi Suite: `multi/patrol.test.js`

Validates reactive auto-spawn behavior. `start` plus a new `loreli`-labeled issue is enough for the reactor to spawn, claim, review, merge, and close.

## Architecture

The tests use MCP `InMemoryTransport` so tool calls match real client behavior. After initiating workflow through tools, tests only observe state via GitHub polling.

```text
E2E test client -> MCP tools -> Loreli server -> reactor/orchestrator -> tmux agents -> GitHub
```

## Configuration Contract

E2E uses default runtime behavior. It does not use test-only product toggles.

- `watch.interval`: 60s
- `timeouts.stall`: 10min
- `timeouts.proxyDiscovery`: 5s
- `merge.hitl`: false
- `merge.base`: read from the target repo's `loreli.yml` at runtime; assertions and issue acceptance text use that resolved branch (not a hardcoded `main`)

## Live Monitor

The monitor streams lifecycle events from `~/.loreli/loreli.log` and node:test output from Cursor terminal files.

Run auto-detection:

```sh
node e2e/monitor.js
```

Run against a specific terminal file:

```sh
node e2e/monitor.js /path/to/terminal.txt
```

Auto-detection matches active runs containing `e2e/single/full-workflow.test.js`, `e2e/multi/workflow.test.js`, or `e2e/multi/patrol.test.js`.

## Troubleshooting

- Loreli log: `~/.loreli/loreli.log`
- tmux panes: `tmux list-panes -a -F '#{session_name} #{pane_id} #{pane_current_command}'`
- Launcher scripts: `.loreli-launch-*.sh` in backend cwd
- GitHub repo state: verify issues, PRs, and discussions directly
