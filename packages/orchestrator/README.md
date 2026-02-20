# loreli/orchestrator

Generic agent lifecycle coordination via EventEmitter. Manages agent spawn/shutdown/kill, reactor polling, stall detection, and activity tracking. Contains zero role-specific logic — all planner/action/review behavior lives in the role packages.

## Research Findings

Node.js built-in `EventEmitter` provides everything needed for lifecycle event dispatch. No external libraries required.

## API Reference

### `Orchestrator` (extends EventEmitter)

```js
import { Orchestrator } from 'loreli/orchestrator';

const orch = new Orchestrator({
  hub, identityRegistry, backendRegistry, storage, config
});
```

#### Constructor Options

| Option | Type | Description |
|--------|------|-------------|
| `hub` | `BaseHub` | Git hosting abstraction |
| `identityRegistry` | `Registry` | Identity assignment and pairing |
| `backendRegistry` | `BackendRegistry` | CLI backend discovery |
| `storage` | `Storage` | Session persistence |
| `config` | `Config` | Optional runtime config |

### Lifecycle Methods

#### `orchestrator.spawn(agent)` → Promise\<void\>

Spawn and register an agent with rollback support. Each step (process start, map registration, activity tracking) is tracked and reversed on failure.

**Emits**: `'spawned'` with `{ name, role, provider }`

#### `orchestrator.shutdown(name, timeout?, reason?)` → Promise\<{acknowledged}\>

Graceful 3-phase shutdown: send request, poll for acknowledgment, force stop.

**Emits**: `'removed'` with `{ name, reason: 'shutdown' }`

#### `orchestrator.kill(name)` → Promise\<void\>

Immediate termination. Last resort for stuck agents.

**Emits**: `'removed'` with `{ name, reason: 'killed' }`

### Coordination Methods

#### `orchestrator.pair(identity)` → object | null

Proxy to `identityRegistry.pair()`. Finds the opposing-provider agent.

#### `orchestrator.enlist(provider, role, opts?)` → Promise\<object\>

Create and spawn a new agent via the Factory.

#### `orchestrator.activity(name)` → void

Record a heartbeat timestamp for an agent. Resets the stall timer. Called by workflow packages when they dispatch work to an agent.

#### `orchestrator.refresh(name)` → Promise\<boolean\>

Check whether an agent's tmux pane has new output since the last check. When output changes, the agent is provably active — `_lastActivity` is updated and `true` is returned. This is the ground truth signal that feeds into `health()` and, transitively, the proof-of-life responder.

Agent-side MCP tool calls (file reads, code analysis, `pr review`) don't update `_lastActivity` because the agent's MCP server runs in a separate process. But every agent action produces terminal output, which `refresh()` detects by comparing MD5 hashes of the last 50 lines of captured pane output.

| Parameter | Type | Description |
|-----------|------|-------------|
| `name` | `string` | Agent identity name |

**Returns**: `true` when pane output changed (agent is active), `false` otherwise.

#### `orchestrator.health(name)` → Promise\<{alive, status, details, outputLength?}\>

Multi-signal health assessment for a named agent. Evaluates tmux/process liveness, agent state machine, tmux pane activity (via `refresh()`), and activity recency.

| Signal | Check | Unhealthy When |
|--------|-------|----------------|
| Process | `agent.alive()` — is the tmux pane alive? | Pane is dead |
| State | `agent.state` — is the agent dormant? | State is `dormant` |
| Pane activity | `refresh()` — has tmux output changed? | (Updates `_lastActivity` if changed) |
| Activity | `_lastActivity` timestamp vs stall timeout | Last activity exceeds stall timeout |
| Output | `agent.capture()` — terminal output length | Included for diagnostics (not a failure signal) |

**Returns**: `{ alive: boolean, status: 'healthy' | 'unhealthy' | 'not-found', details: string, outputLength?: number }`

Used by the proof-of-life reactor responder to answer liveness queries. The `refresh()` call inside `health()` ensures that agents actively working (producing terminal output) are reported as healthy even when `_lastActivity` is stale — this is what makes PoL verdicts accurate for local agents.

#### `orchestrator._removed` → Set\<string\>

Tracks agents locally killed or shut down during this orchestrator's lifetime. Populated by `kill()` and `shutdown()`. Used by workflow eviction logic to distinguish between genuinely foreign agents (from other orchestrators) and agents this orchestrator already cleaned up — preventing unnecessary proof-of-life network calls.

### Scaling

#### `orchestrator.scale(repo)` → Promise\<Array\<{role, agent}\>\>

Demand-driven scaling: collect demand signals from all registered workflows, then spawn agents to fill deficits — respecting global caps, per-role caps, rate limits, and cooldowns.

Runs after all workflow handlers in the reactor chain so demand signals reflect the latest hydrated state. Spawns are capped by `maxPerTick` to avoid resource spikes.

**Priority order**: reviewer > risk > action > planner. Reviewers unblock merges, risk unblocks reviewers, so they are filled first when at the global cap.

**Cross-provider enforcement**: Reviewer and risk agents are always spawned on the opposite side (yin/yang) of the action agents they will pair with. If no opposing-side provider is available, `scale()` skips the spawn entirely rather than falling back to a same-side provider. A same-side agent would create phantom supply — `demand()` reports "fully staffed" while `scan()`/`assess()` can never dispatch the agent, causing permanent deadlock.

**Provider alternation**: When spawning multiple agents for a role, providers are alternated (yin/yang) to maintain adversarial diversity.

**Interactive preference**: For reviewer roles, `preferInteractive()` is used to select long-lived backends (Claude, Cursor) over one-shot backends (Codex), avoiding the spawn/exit/re-dispatch cycle.

```js
const spawned = await orchestrator.scale('owner/repo');
// [{ role: 'reviewer', agent: 'jazz-0' }, { role: 'action', agent: 'optimus-1' }]
```

#### `orchestrator.workflows` → Map\<string, Workflow\>

Map of role name to workflow instance. Populated during start. Used by `scale()` to collect demand signals.

### Reactor (Polling Loop)

#### `orchestrator.register(name, handler)` → void

Register a reactor handler called on every tick.

#### `orchestrator.tick(repo)` → Promise\<void\>

Execute one polling iteration: call all registered handlers.

#### `orchestrator.watch(repo)` → void

Start the polling reactor loop on a configurable interval.

#### `orchestrator.unwatch()` → void

Stop the polling reactor loop.

### Monitor (Stall Detection)

#### `orchestrator.monitor()` → void

Start stall detection with 3-tier escalation:
- **Tier 1** (1x timeout): Nudge agent with a status request
- **Tier 2** (2x timeout): Emit `'stall'` event with severity `'warning'`
- **Tier 3** (3x timeout): Kill agent and emit `'stall'` with `'critical'`

**Emits**: `'stall'` with `{ name, elapsed, severity }`

This serves as the safety net for agents that become stuck despite the autonomous-mode directives in their prompt templates. All agent prompts (action, planner, reviewer) include explicit instructions prohibiting interactive behavior — but if an agent ignores those directives and blocks on user input, stall detection will eventually kill it and release the claimed work for re-dispatch.

#### `orchestrator.stopMonitor()` → void

Stop the stall detection interval.

### Death Snapshots

#### `orchestrator.snapshot(name, agent)` -> Promise\<void\>

Capture a dying agent's terminal output and persist it to `~/.loreli/sessions/<sessionId>/logs/<name>.death.log`. Called automatically before `agent.stop()` in all exit paths (`reconcile`, `kill`, `shutdown`) so diagnostic output is never lost.

Requires `remain-on-exit` on the agent's tmux pane — interactive agents (`CliAgent.spawn()`) set this automatically so the pane survives after the process exits, preserving output for capture.

Non-fatal: silently skips when session or storage is unavailable, or when pane capture fails. Death snapshots are subject to the same session cleanup lifecycle as other session data — `Storage.prune()` removes them when the session expires.

```
~/.loreli/sessions/<sessionId>/logs/
  optimus-0.death.log     # captured terminal output at time of death
  megatron-0.death.log
```

### Events

| Event | Payload | When |
|-------|---------|------|
| `spawned` | `{ name, role, provider }` | Agent successfully spawned |
| `removed` | `{ name, reason }` | Agent shut down or killed |
| `stall` | `{ name, elapsed, severity }` | Stall threshold exceeded |
| `rapid-death` | `{ name, backend, reason? }` | Agent died within seconds of spawn |

Role packages subscribe to these events via their `events()` method on the Workflow base class. The orchestrator itself never posts GitHub comments or claims issues — that's the role packages' responsibility.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `Agent "{name}" not found` | shutdown/kill called with unknown name | Check agent exists via `agents` Map |
| `Spawn failed` | Agent process could not start | Check backend CLI availability |
| `No backends available` | Factory has no discovered backends | Run `backendRegistry.discover()` |

## Scope Boundary

**In scope**: Agent lifecycle (spawn, shutdown, kill), reactor polling, stall detection, activity tracking, event emission, demand-driven scaling, agent health assessment.

**Out of scope**: Role-specific logic (claiming, reviewing, planning), GitHub comments, prompt rendering, workspace preparation.
