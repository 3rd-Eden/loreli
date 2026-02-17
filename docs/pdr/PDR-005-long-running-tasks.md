# PDR-005: Long-Running Tasks

| Field | Value |
|-------|-------|
| **Priority** | P1 |
| **Status** | Draft |
| **Effort** | S |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Increasing levels of autonomy" |

## Problem Statement

The Harness Engineering article reports: "We regularly see single Codex runs work on a single task for upwards of six hours (often while the humans are sleeping)." A single prompt can trigger an agent to implement a feature, validate it by driving the application, open a PR, respond to feedback, and iterate to completion — all autonomously over many hours.

Loreli's stall detection system in `packages/orchestrator/src/index.js` is designed to catch stuck agents, but its implementation uses elapsed time since last activity as the sole signal. The default stall timeout is 10 minutes (`timeouts.stall: 600000` in `packages/config/src/defaults.js`). The 3-tier escalation fires at 1x (nudge), 2x (warning), and 3x (kill) — meaning a 6-hour task would be killed at the 30-minute mark. This fundamentally conflicts with the long-running autonomous work patterns the article describes.

Additionally, the nudge mechanism sends a message to the agent asking for status. For one-shot agents (Codex), this is explicitly skipped because `send()` kills the tmux pane and replaces it with a new prompt — destroying all in-progress work. But for interactive agents, the nudge can interrupt deep work and force the agent into a status-reporting loop rather than productive work.

## Current State

### Stall detection (`packages/orchestrator/src/index.js`, lines 553-633)

```js
this.stallTimeout = this.cfg?.get?.('timeouts.stall') ?? 600000; // 10 minutes

// Tier 1 (1x = 10 min): Nudge — send message asking for status
// Tier 2 (2x = 20 min): Warning — emit event, role packages post GitHub comment
// Tier 3 (3x = 30 min): Kill — force kill and release claimed issues
```

- Monitor runs on `setInterval(checkStalls, min(stallTimeout / 2, 60000))`
- Activity timestamp is set by `activity(name)` — called when agents make MCP tool calls
- Dormant agents are exempted from nudge/warning but killed at 3x for cleanup
- One-shot agents are exempted from nudge (send would destroy work)

### Activity tracking

`_lastActivity` map stores ISO timestamps. Updated when:
- Agent is spawned (`spawn()` — initial timestamp)
- MCP tool calls are made (via `orchestrator.activity(name)` in workflow dispatches)
- Relay completes (`relay()` in action workflow)

There is no file-system-level activity detection. An agent that is actively writing code but hasn't called an MCP tool in 10 minutes will be considered stalled.

### Config defaults (`packages/config/src/defaults.js`)

```js
timeouts: {
  stall: 600000,     // 10 min
  shutdown: 60000,   // 1 min
  poll: 2000         // 2 sec
}
```

No per-task timeout overrides. No task complexity classification. No activity signal beyond MCP tool calls.

## Requirements

1. **R1: Task-level timeout overrides** — Issues must be able to specify a stall timeout that overrides the global default. Complex tasks should get longer leashes without changing the global timeout (which protects against genuinely stuck agents on simple tasks).

2. **R2: Activity-based stall detection** — Stall detection must consider signals beyond "time since last MCP tool call." Relevant signals include: recent git commits in the workspace, file modifications, tmux pane output changes, and process CPU usage.

3. **R3: Long-running task profile** — `loreli.yml` must support a task profile that configures generous timeouts, disables nudging, and adjusts escalation tiers for tasks expected to run hours.

4. **R4: Nudge suppression** — The Tier 1 nudge must be suppressible per-task or per-agent. Some tasks benefit from being left alone — the nudge adds context-switching overhead and token cost without value.

5. **R5: Progress heartbeat** — Agents must have a low-cost way to signal progress without completing an MCP tool call. A simple `heartbeat` MCP tool (or implicit heartbeat on any tool call) would reset the stall timer without producing output.

6. **R6: Overnight mode** — Loreli must support a mode where agents are dispatched with the expectation that no human will be available for hours. This means: generous stall timeouts, no nudging, graceful degradation when GitHub rate limits reset overnight.

## Design Constraints

- **MCP tools are the agent interface**: Heartbeats and progress signals must flow through the MCP tool surface, not through file watchers or process monitoring (which would add OS-level dependencies).
- **No mocks**: Tests for stall detection must exercise real timers and real agent lifecycle, not mock `Date.now()`.
- **Themed identity**: Long-running agents keep their identity and session state across extended runs — no identity rotation mid-task.

## Proposed Solution

### Task-level timeout via issue metadata

Issues can specify a complexity hint in their body or labels:

```markdown
<!-- loreli:timeout value="3600000" -->
```

Or via labels: `loreli:complexity-high` (maps to a configured multiplier).

The action workflow reads this metadata before dispatching and passes it to the orchestrator:

```js
// In action work() / _dispatch()
const timeout = parseTimeout(issue) ?? this.orchestrator.stallTimeout;
this.orchestrator.setStallTimeout(agent.identity.name, timeout);
```

### Per-agent stall timeout

Extend the orchestrator to support per-agent timeouts:

```js
// New: per-agent timeout overrides
this._stallOverrides = new Map(); // name → timeout ms

setStallTimeout(name, timeout) {
  this._stallOverrides.set(name, timeout);
}

// In checkStalls(): use per-agent timeout when available
const stallTimeout = self._stallOverrides.get(name) ?? self.stallTimeout;
```

### Activity-based detection

Add workspace file modification checking as a secondary signal:

```js
// In checkStalls(), before triggering Tier 1:
const cwd = agent.cwd;
if (cwd) {
  const mtime = await latestModification(cwd); // stat the workspace
  if (mtime > lastActivity) {
    self._lastActivity.set(name, mtime.toISOString());
    continue; // agent is actively writing files — not stalled
  }
}
```

`latestModification()` checks the most recent mtime under the workspace, excluding `.git/` and `node_modules/`. This is cheap (single `find` or `stat` call) and provides ground truth about agent activity.

### Heartbeat MCP tool

Add a lightweight `heartbeat` tool to the agent tool set:

```js
heartbeat: {
  title: 'Heartbeat',
  description: 'Signal that you are still working. Resets the stall timer without producing output. Call this periodically during long tasks.',
  schema: { type: 'object', properties: {} },
  async exec(_args, ctx) {
    // Activity is recorded by the MCP server on every tool call,
    // so just returning success is sufficient.
    return { content: [{ type: 'text', text: 'ok' }] };
  }
}
```

### Config extension (`loreli.yml`)

```yaml
timeouts:
  stall: 600000          # Default 10 min
  stall_max: 21600000    # Max allowed override (6 hours)
  nudge: true            # Enable Tier 1 nudge (set false for long tasks)

# Task profiles
profiles:
  overnight:
    stall: 7200000       # 2 hours
    nudge: false
  complex:
    stall: 3600000       # 1 hour
    nudge: false
```

Profiles can be referenced by name in issue metadata: `<!-- loreli:profile value="overnight" -->`.

## Alternatives Considered

1. **Increase global timeout** — Set `timeouts.stall` to 6 hours globally. Rejected: this would mask genuinely stuck agents on simple tasks. A 5-minute task that runs for 6 hours is clearly broken. Per-task overrides are the right granularity.

2. **Disable stall detection entirely** — Remove stall detection for experienced teams. Rejected: stall detection is a safety net that prevents resource waste. Disabling it removes the safety net entirely rather than tuning its sensitivity.

3. **Agent-side keepalive** — Require agents to call a tool every N minutes. Rejected: adds overhead to agent prompts and wastes tokens on keepalive calls. File modification detection provides the same signal passively.

4. **External process monitor** — Use OS-level process monitoring (CPU, memory) to detect activity. Rejected: adds platform-specific dependencies. File modification is cross-platform and sufficient.

## Dependencies

- **Independent of**: All other PDRs — can be implemented standalone
- **Enhances**: PDR-001 (long-running agents benefit from runtime staying alive), PDR-004 (gardening cycles may run for extended periods)

## Effort Estimate

**S** — Per-agent timeout overrides and heartbeat tool are small additions to existing code. File modification detection is a new function but straightforward. Config profiles are schema additions. Estimated 2-3 days.

## Open Questions

1. **File modification granularity**: Should `latestModification()` check all files or only tracked files? Checking all files is simpler but may produce false positives from editor autosave or build artifacts.

2. **Profile inheritance**: Should profiles be composable (e.g. `overnight` inherits from `complex` and adds `nudge: false`)? This adds complexity for marginal benefit.

3. **Stall detection for browser tasks**: When PDR-001 (application legibility) is implemented, agents may spend time driving the browser without modifying files. Should browser CDP activity count as "not stalled"?

4. **Recovery after false kill**: If stall detection incorrectly kills a long-running agent, the issue is released and may be re-claimed. Should there be a "no re-claim" cool-down to prevent thrashing?
