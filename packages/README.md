# Package Development Guide

This document is for contributors and maintainers working on Loreli internals.

For installation, setup, and operating Loreli as a consumer, use the root guide: [`README.md`](../README.md).

## Published Package Documentation

Loreli exposes subpath imports (for example, `loreli/mcp`, `loreli/agent`, `loreli/context`) through the root package `exports` map.
Each exported subpackage has a README under `packages/<name>/README.md`, and these package READMEs are included in the published npm tarball.

## Architecture

```mermaid
graph TD
  User["User / Parent Agent"] -->|"MCP tools"| Server["loreli/mcp"]
  Server -->|"spawns via tmux"| Claude["Claude Backend"]
  Server -->|"spawns via tmux"| Cursor["Cursor Backend"]
  Server -->|"spawns via tmux"| Codex["Codex Backend"]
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
  Codex -->|"interactive"| GH
```

## Subpackage Index

| Import | Purpose | Documentation |
|--------|---------|---------------|
| `loreli/mcp` | MCP server with orchestration tools, workflow engine, and CLI entry | [`packages/mcp/README.md`](./mcp/README.md) |
| `loreli/orchestrator` | Agent lifecycle coordination, reactor polling, stall detection | [`packages/orchestrator/README.md`](./orchestrator/README.md) |
| `loreli/config` | Configuration loading, schema, and layered resolution | [`packages/config/README.md`](./config/README.md) |
| `loreli/hub` | Provider-agnostic git hosting abstraction for GitHub APIs | [`packages/hub/README.md`](./hub/README.md) |
| `loreli/agent` | Agent lifecycle and backend implementations | [`packages/agent/README.md`](./agent/README.md) |
| `loreli/identity` | Theme-driven agent identity generation and pairing | [`packages/identity/README.md`](./identity/README.md) |
| `loreli/tmux` | Node.js wrapper for tmux session and pane management | [`packages/tmux/README.md`](./tmux/README.md) |
| `loreli/workspace` | Worktree lifecycle, workspace scaffolding, and git operations | [`packages/workspace/README.md`](./workspace/README.md) |
| `loreli/session` | Persistent detached session storage and lifecycle | [`packages/session/README.md`](./session/README.md) |
| `loreli/log` | Structured logging with per-session and per-agent context | [`packages/log/README.md`](./log/README.md) |
| `loreli/workflow` | Base abstractions for role workflows and prompt rendering | [`packages/workflow/README.md`](./workflow/README.md) |
| `loreli/planner` | Planning workflow via GitHub Discussions | [`packages/planner/README.md`](./planner/README.md) |
| `loreli/action` | Issue claim-work PR execution workflow | [`packages/action/README.md`](./action/README.md) |
| `loreli/review` | PR review workflow, signoff, and merge gating | [`packages/review/README.md`](./review/README.md) |
| `loreli/risk` | Risk assessment workflow for pull requests | [`packages/risk/README.md`](./risk/README.md) |
| `loreli/context` | Read-path context resolution across git and GitHub artifacts | [`packages/context/README.md`](./context/README.md) |
| `loreli/knowledge` | Feedback classification and promotion workflow | [`packages/knowledge/README.md`](./knowledge/README.md) |
| `loreli/marker` | Machine-readable marker parsing and serialization | [`packages/marker/README.md`](./marker/README.md) |
| `loreli/test-utils` | Shared test helpers and integration test guards | [`packages/test-utils/README.md`](./test-utils/README.md) |

## Development

The example below demonstrates the standard setup and test commands for developing Loreli. This matters because local development requires a working dependency install and consistent test expectations, and you should expect each command to complete without errors with tests reporting pass or skip states.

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

For CI or local unit-only runs, set `LORELI_TEST_MODE=unit` and use `pnpm test:ci`. This matters because it disables backend-dependent agentic suites, and you should expect those suites to be skipped with a clear reason.

Secret scanning runs automatically on commit, git push, and npm publish. This matters because it keeps credentials from ever reaching npm or GitHub, and the expected behavior is a failed commit/push/publish with a secretlint report if anything suspicious is detected. The example below shows the manual scan command; you should expect a clean exit on success or a secretlint report when issues are found.

```bash
pnpm lint:secrets
```

## Test Utilities

Integration-test helpers live in [`packages/test-utils/README.md`](./test-utils/README.md).

Key shared values used by tests:

| Name | Source | Purpose |
|------|--------|---------|
| `TEST_REPO` | `LORELI_TEST_REPO` env var | Target GitHub repo for integration/e2e tests. |
| `TEST_SESSION` | `loreli-test-<pid>` | Per-process tmux session name used by test agents. |

Common usage pattern:

1. Guard tests with `skipWithoutToken()` and `skipWithoutTestRepo()`.
2. Create real clients/helpers with `createHub()` and `createConfig()`.
3. Use `resetTestSession()`/`killTestSession()` around suites that spawn agents.
