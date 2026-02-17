# PDR-001: Application Legibility

| Field | Value |
|-------|-------|
| **Priority** | P0 |
| **Status** | Draft |
| **Effort** | XL |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Increasing application legibility" |

## Problem Statement

The Harness Engineering article describes application legibility as the key that unblocked their velocity bottleneck. Their agents can boot the target application per git worktree, drive it via Chrome DevTools Protocol (DOM snapshots, screenshots, navigation), and query ephemeral per-worktree observability stacks (logs via LogQL, metrics via PromQL). Each worktree gets a fully isolated runtime that is torn down when the task completes. This enables agents to reproduce bugs, validate fixes, and reason about UI behavior directly — without human QA involvement.

Loreli today creates isolated git clones per agent (`loreli/workspace` — `create()` in `packages/workspace/src/index.js`) but provides no runtime environment. Agents produce code they cannot validate against a running instance. The workspace package scaffolds MCP configs, deny hooks, and git authentication, but nothing for application boot, browser interaction, or observability. Agents are write-only: they create code and open PRs, but human QA must verify correctness.

This is the single largest leverage gap. Without it, agents cannot self-verify, bug reproduction requires human intervention, and QA capacity becomes the bottleneck — exactly the problem the article describes as their initial blocker.

## Current State

### Workspace lifecycle (`packages/workspace/src/index.js`)

- `mirror()` — clones a bare mirror of the target repo under `~/.loreli/repos/`
- `create()` — clones from the bare mirror into `~/.loreli/workspaces/loreli-{name}/`, creates a named agent branch, configures push URL and credential helper
- `prepare()` — scaffolds `.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`, deny hooks, `.gitignore`
- `reset()` — fetches latest origin, creates per-issue branch from `origin/main`
- `commitAndPush()` — stages, commits, pushes (used by PR tool and relay)

None of these functions boot an application, start services, or provide runtime feedback.

### Agent backends (`packages/agent/src/cli.js`)

CLI backends (Claude, Cursor, Codex) are launched via tmux with a launcher script that exports env vars and runs the CLI binary. The agent's working directory is the git clone. Agents can run shell commands (subject to deny hooks) but have no structured way to start/stop the application or query runtime state.

### MCP agent tools (`packages/mcp/src/tools/github.js`)

Agent tools (`plan`, `pr`, `comment`, `read`) are all GitHub-interaction tools. No tool provides runtime feedback (logs, screenshots, health checks, metrics).

## Requirements

1. **R1: Per-workspace application boot** — Loreli must be able to start the target application within an agent's workspace directory. The boot mechanism must be configurable per repository (not all repos boot the same way). Boot must produce a reachable endpoint (URL or port) that other requirements can consume.

2. **R2: Boot lifecycle management** — Application instances must start when an agent begins work on an issue and stop when the agent is killed, shuts down, or the PR is merged. Zombie processes must not accumulate across task cycles.

3. **R3: Health check** — Loreli must verify that the booted application is healthy before dispatching work to the agent. A readiness probe (HTTP health endpoint, TCP port check, or process liveness) must be configurable.

4. **R4: Log access** — Agents must be able to query application logs from their running instance. Logs must be scoped to the agent's workspace (not shared across agents). Access must be via an MCP tool so agents don't need to parse raw files.

5. **R5: Browser/UI validation** — For web applications, agents must be able to capture screenshots, inspect DOM state, and navigate pages. This must work headlessly (no display server required). The interface must be an MCP tool.

6. **R6: Ephemeral teardown** — All runtime artifacts (processes, containers, volumes, log files) must be cleaned up when the workspace is destroyed. No persistent state may leak between task cycles.

7. **R7: Configuration via `loreli.yml`** — Boot commands, health probes, log paths, and browser endpoints must be configurable in `loreli.yml` so each target repository can define its own runtime setup.

8. **R8: Docker Compose support** — As the most common multi-service setup, `docker compose up` must be a first-class supported boot mechanism with per-workspace project isolation.

9. **R9: No mandatory runtime dependency** — Repositories that don't configure a runtime must continue to work exactly as today. Application legibility is opt-in.

## Design Constraints

- **GitHub is the single source of truth**: Runtime configuration lives in `loreli.yml` (committed to the target repo), not in local files or Loreli's session storage. Health status may be transient but the configuration is versioned.
- **MCP tools are the agent interface**: Agents access runtime state through MCP tools (`logs`, `screenshot`, `health`), never by parsing raw files or running ad-hoc shell commands.
- **Deny hooks enforce boundaries**: Browser and log tools are Loreli-provided. Agents should not need `curl` or browser binaries directly.
- **Open source mindset**: Prefer existing packages for CDP interaction (Puppeteer, Playwright) and log tailing (e.g. `tail-file`, Docker API). Do not build a custom browser engine.
- **Idempotent bootstrap**: If `loreli.yml` defines a `runtime` section, bootstrap validates it; if not, bootstrap does nothing runtime-related.

## Proposed Solution

### New package: `loreli/runtime`

A new package under `packages/runtime/` that manages per-workspace application lifecycle.

#### Config schema extension (`loreli.yml`)

```yaml
runtime:
  boot: "docker compose up -d"      # Command to start the application
  shutdown: "docker compose down"    # Command to stop (default: kill process group)
  health:
    url: "http://localhost:3000/health"  # HTTP readiness probe
    timeout: 30000                       # ms to wait for healthy
    interval: 1000                       # ms between probe attempts
  logs:
    command: "docker compose logs -f"    # Command to stream logs
    path: null                           # Or a file path to tail
  browser:
    url: "http://localhost:3000"         # Base URL for CDP navigation
    headless: true                       # Chromium launch mode
```

#### API surface

```js
import { Runtime } from 'loreli/runtime';

const rt = new Runtime({ cwd, config });
await rt.boot();        // Start application, wait for health
await rt.logs(query);   // Query recent logs (returns string)
await rt.screenshot();  // Capture page screenshot (returns Buffer)
await rt.navigate(url); // Navigate browser to URL
await rt.shutdown();    // Stop application and browser
```

#### Integration points

1. **`workspace.create()`** — After cloning and preparing MCP configs, call `runtime.boot()` if `runtime.boot` is configured. Store the Runtime instance on the agent object.
2. **`workspace.clean()`** — Call `runtime.shutdown()` before removing the workspace directory.
3. **`orchestrator.kill()`** — Call `runtime.shutdown()` during cleanup phase.
4. **New MCP agent tools** — Register `logs`, `screenshot`, `health` tools in the agent tool set (alongside `plan`, `pr`, `comment`, `read`).

#### Boot lifecycle in the orchestrator

```
agent.spawn()
  └─ workspace.create()
       └─ runtime.boot()
            └─ health.probe() → ready
                 └─ dispatch prompt to agent

agent.stop() / orchestrator.kill()
  └─ runtime.shutdown()
       └─ workspace.clean()
```

### New MCP tools for agents

| Tool | Description |
|------|-------------|
| `logs` | Query application logs. Accepts optional `query` string (grep/filter) and `lines` count. Returns log text. |
| `screenshot` | Capture a screenshot of the running application. Accepts optional `url` path. Returns base64-encoded image. |
| `health` | Check application health status. Returns boot state, uptime, and health probe result. |

### Docker Compose isolation

Each workspace gets its own Compose project name derived from the agent identity: `COMPOSE_PROJECT_NAME=loreli-{agentName}`. This ensures containers, networks, and volumes are fully isolated between agents working on the same repository.

### Browser integration

Use Puppeteer (Chrome DevTools Protocol) in headless mode. The `loreli/runtime` package manages a single browser instance per workspace, launched on boot and closed on shutdown. Agents interact through the `screenshot` and `navigate` MCP tools — they never launch browsers directly.

## Alternatives Considered

1. **Agent-side boot via shell commands** — Let agents run `npm start` or `docker compose up` themselves via shell. Rejected: agents waste tokens debugging boot failures, deny hooks may block required commands, and there's no lifecycle management or cleanup guarantee.

2. **Centralized dev server shared across agents** — Run one instance of the application that all agents share. Rejected: violates workspace isolation (agents would see each other's changes), introduces contention, and prevents per-agent testing of different branches.

3. **CI-only validation** — Push code, let CI run tests, parse results. Rejected: too slow for the feedback loop (minutes vs seconds), doesn't support interactive UI validation, and doesn't enable bug reproduction.

4. **MCP sampling for validation** — Use the LLM host's sampling API to describe expected behavior and ask the model to validate. Rejected: doesn't provide ground truth — the model would be evaluating its own output without runtime evidence.

## Dependencies

- None (foundational — other PDRs depend on this)
- **Enhances**: PDR-002 (self-review loop uses runtime to validate before PR creation)
- **Enhanced by**: PDR-005 (long-running tasks need runtime to stay alive across extended sessions)

## Effort Estimate

**XL** — This is the largest PDR. It requires a new package, config schema extension, three new MCP tools, integration with workspace/orchestrator lifecycle, Docker Compose isolation, and Puppeteer/CDP integration. Estimated 2-3 weeks of focused work including tests and documentation.

## Open Questions

1. **Port allocation**: When multiple agents boot the same application, how do we ensure port isolation? Options: randomized ports via env var, Docker network isolation, or socket-based health probes.

2. **Resource limits**: Should Loreli enforce memory/CPU limits on booted applications to prevent agents from starving each other? Docker Compose resource constraints are straightforward; bare-process limits are harder.

3. **Non-web applications**: The browser integration assumes a web UI. How should CLI tools, APIs, or batch jobs expose their state to agents? A generic "output capture" mechanism may be needed alongside the browser-specific tools.

4. **Screenshot format**: Should screenshots be returned as base64 in the MCP response (large context consumption) or saved to the workspace and referenced by path? The article mentions DOM snapshots as more token-efficient than screenshots.

5. **Startup ordering**: For multi-service applications (database + API + frontend), should Loreli manage service ordering or delegate to Docker Compose's `depends_on`? Delegating is simpler but less portable to non-Docker setups.
