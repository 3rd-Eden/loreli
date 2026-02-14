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

Record a heartbeat timestamp for an agent. Resets the stall timer.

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

#### `orchestrator.stopMonitor()` → void

Stop the stall detection interval.

### Events

| Event | Payload | When |
|-------|---------|------|
| `spawned` | `{ name, role, provider }` | Agent successfully spawned |
| `removed` | `{ name, reason }` | Agent shut down or killed |
| `stall` | `{ name, elapsed, severity }` | Stall threshold exceeded |

Role packages subscribe to these events via their `events()` method on the Workflow base class. The orchestrator itself never posts GitHub comments or claims issues — that's the role packages' responsibility.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `Agent "{name}" not found` | shutdown/kill called with unknown name | Check agent exists via `agents` Map |
| `Spawn failed` | Agent process could not start | Check backend CLI availability |
| `No backends available` | Factory has no discovered backends | Run `backendRegistry.discover()` |

## Scope Boundary

**In scope**: Agent lifecycle (spawn, shutdown, kill), reactor polling, stall detection, activity tracking, event emission.

**Out of scope**: Role-specific logic (claiming, reviewing, planning), GitHub comments, prompt rendering, workspace preparation.
