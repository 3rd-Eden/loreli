# loreli/planner

Planning workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage planner agents — dispatching objectives, adversarial plan review via yin/yang pairing, and promoting approved drafts to issues.

## Research Findings

No existing npm packages cover planning workflow with cross-provider adversarial review. This is domain-specific to Loreli's yin/yang agent model.

## API Reference

### `PlannerWorkflow` (extends Workflow)

```js
import { PlannerWorkflow } from 'loreli/planner';

const planner = new PlannerWorkflow(orchestrator, hub);
```

The constructor accepts the orchestrator (EventEmitter) and hub (GitHub API). The workflow auto-registers its reactor handlers and event listeners when `setup()` is called.

#### Static Properties

| Property | Value | Description |
|----------|-------|-------------|
| `role` | `'planner'` | Agent role this workflow manages |
| `template` | `prompts/planner.md` | Mustache template for planner prompts |

### Methods

#### `planner.plan(repo, objective)` → Promise\<{planners, boardId}\>

Dispatch the planning objective to all available planner agents. Creates or finds the project board, renders the planner prompt with the objective, and sends to each agent.

The example below shows how `start_planning` triggers the planning workflow. The orchestrator coordinates agent lifecycle, while the planner package owns the planning logic:

```js
const result = await planner.plan('owner/repo', 'Build auth module');
// { planners: ['optimus-0'], boardId: 'board-123' }
```

#### `planner.review(repo, boardId)` → Promise\<{reviewer, drafts}\>

Dispatch plan drafts for adversarial review by a yin/yang-paired reviewer. Finds an opposing-provider reviewer (auto-enlisting if needed), fetches drafts from the board, and renders the reviewer prompt with draft summaries.

Returns `{ reviewer: null, drafts: 0 }` when no reviewer can be determined.

#### `planner.promote(repo)` → Promise\<Array\<{number, title}\>\>

Check for dual cross-provider sign-off and auto-promote approved drafts to issues. Requires both a planner and opposing reviewer to have signed off.

### Reactor Handlers

The planner registers a `promote` handler with the orchestrator's reactor that runs on every tick:

```js
// Registered automatically via setup()
planner.reactor() // → { promote: fn }
```

### Events

The planner subscribes to no orchestrator events currently. All coordination happens through explicit method calls from the MCP tools layer.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `No planner agents available` | plan() called with no planner agents | Add a planner agent first |

## Scope Boundary

**In scope**: Plan dispatch, adversarial plan review, draft promotion, planner prompt rendering.

**Out of scope**: Agent lifecycle, escalation UI (handled by MCP tools), board creation (delegated to hub).
