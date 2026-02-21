# loreli/test-utils

Shared test infrastructure for Loreli integration tests. Consolidates helpers from `hub/test/helpers.js` and `mcp/test/helpers.js` into a single canonical location.

## API Reference

### Constants

| Name | Description |
|------|-------------|
| `TEST_REPO` | Test repository — set via `LORELI_TEST_REPO` env var (no default; tests skip when unset) |
| `TEST_SESSION` | Tmux session name for test agents (`loreli-test-<pid>`) |

### Functions

#### `testIdentity()` → Identity

Create a stable test identity for integration tests. All automated test interactions use this identity.

#### `ensureTestLabels(hub, repo)` → Promise\<void\>

Ensure the test identity's labels exist in the test repository. Must be called once before scoped hub operations.

#### `skipWithoutToken(t)` → boolean

Skip guard for tests requiring `GITHUB_TOKEN`.

#### `skipWithoutTestRepo(t)` → boolean

Skip guard for tests requiring `LORELI_TEST_REPO`.

#### `skipWithoutBackends(t, backends)` → Promise\<boolean\>

Skip guard for tests requiring real CLI backends (claude, codex, etc.) on PATH and a working tmux install.

#### `createHub()` → GitHubHub

Create a real GitHubHub instance from the environment token.

#### `createConfig(hub?, overrides?)` → Promise\<Config\>

Create a real Config instance, optionally loading from the test repo.

#### `createAgent(backends, registry, role, provider?, opts?)` → Promise\<object\>

Discover real backends and create a real agent for the given provider and role. Agents are assigned to the `loreli-test` tmux session.

#### `createTmpDir(prefix?)` → Promise\<string\>

Create a temporary directory for test artifacts.

#### `resetTestSession()` → Promise\<void\>

Kill and recreate the test tmux session with retry logic.

#### `killTestSession()` → Promise\<void\>

Kill the test tmux session entirely.

### Classes

#### `Cleanup`

Tracks GitHub resources (issues, PRs, branches, discussions) created during tests and provides `flush()` for best-effort cleanup.

```js
const cleanup = new Cleanup(hub, TEST_REPO);
cleanup.issues.push(issue.number);
await cleanup.flush();
```

### Re-exports

This package re-exports core classes used frequently in integration tests so test files can import from one place:

- `GitHubHub` (from `loreli/hub`)
- `Config` (from `loreli/config`)
- `Identity`, `Registry` (from `loreli/identity`)
- `BackendRegistry` (from `loreli/agent`)
- `Storage` (from `loreli/session`)

## Scope Boundary

**In scope**: Test skip guards, GitHub resource cleanup, agent creation helpers, tmux session management, test identity.

**Out of scope**: Test framework configuration, assertions, test runner setup.
