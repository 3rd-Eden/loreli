# loreli/action

Action workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage action agents — issue claiming, work dispatch, one-shot relay, rework from human feedback, and the claim protocol.

## Research Findings

No existing npm packages cover a claim-work-review cycle with cross-provider pairing. This is domain-specific to Loreli's orchestration model.

## API Reference

### `ActionWorkflow` (extends Workflow)

```js
import { ActionWorkflow } from 'loreli/action';

const action = new ActionWorkflow(orchestrator, hub);
```

#### Static Properties

| Property | Value | Description |
|----------|-------|-------------|
| `role` | `'action'` | Agent role this workflow manages |
| `template` | `prompts/action.md` | Mustache template for action prompts |

### Methods

#### `action.work(repo)` → Promise\<Array\<{issue, agent, reviewer}\>\>

Dispatch the work cycle to action agents. Fetches unclaimed issues, assigns them round-robin to action agents, pairs each with an opposing-provider reviewer (auto-enlisting if needed), claims issues on GitHub, and renders/sends the action prompt.

```js
const assignments = await action.work('owner/repo');
// [{ issue: 42, agent: 'optimus-0', reviewer: 'megatron-0' }]
```

#### `action.relay(agent, repo, issueNumber)` → Promise\<void\>

One-shot relay for non-interactive agents (codex). Polls until the agent exits, captures output, strips ANSI, and posts as a GitHub comment.

#### `action.rework(repo, pr, feedback)` → Promise\<{reworkAgent, hitlAt}\>

Handle human feedback on an HITL PR by dispatching to an existing action agent or spawning a fresh one. Renders the HITL section of the action prompt.

#### `action.claim(repo, number)` → Promise\<void\>

Post a claim comment on an issue using the hub's scoped identity.

#### `action.claimant(repo, number)` → Promise\<string|null\>

Determine who claimed an issue by parsing claim comments.

### Reactor Handlers

The action workflow registers a `dispatch` handler that runs on every reactor tick. It checks for unclaimed `loreli`-labeled issues and dispatches available agents. When no agents are available and unclaimed issues exist, `dispatch` auto-spawns a single action agent via `enlist()`, mirroring the `rework()` auto-spawn pattern. Humans or agents can call `add_agent` for additional capacity beyond this default.

The reactive cycle is: spawn on demand, do work, get reaped when idle. On the next tick, if more work exists, another agent spawns.

### Foreign Claim Gating

When `dispatch()` encounters an issue claimed by an agent not in the local orchestrator's map, it classifies the claim before acting:

| `_stale()` result | Meaning | Action |
|-------------------|---------|--------|
| `false` | Agent is local and active | Skip — already being worked |
| `true` | Agent was locally killed/shut down, or is dormant | Release claim immediately |
| `'foreign'` | Agent belongs to another orchestrator | Run proof-of-life protocol |

For foreign claims, `_checkForeignClaim()` runs the four-gate eviction protocol (see root README) before releasing. This prevents an orchestrator restart from duplicating work that another orchestrator's agents are still actively performing.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `No action agents available` | work() called with no action agents and no backends discovered | Ensure at least one backend CLI is on PATH |

## Scope Boundary

**In scope**: Issue claiming, work dispatch, one-shot relay, rework, action prompt rendering, claim protocol.

**Out of scope**: PR review (review package), planning (planner package), agent lifecycle (orchestrator).
