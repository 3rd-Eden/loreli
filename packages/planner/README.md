# loreli/planner

Planning workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage planner agents — dispatching objectives, adversarial plan review via yin/yang pairing, and promoting approved discussions to issues.

## Research Findings

No existing npm packages cover planning workflow with cross-provider adversarial review. This is domain-specific to Loreli's yin/yang agent model.

## Architecture

The planner uses **GitHub Discussions** as its planning primitive. Discussions in a "Loreli" category serve as the workspace where plans are proposed, reviewed, revised, and eventually promoted to real issues.

Labels act as a state machine on each discussion:

| State | Labels Present | Next Action |
|-------|---------------|-------------|
| Needs review | _(none)_ | Reviewer dispatched |
| Changes requested | `loreli:changes-requested` | Planner revises |
| Approved | `loreli:approved` | Promoted to issue |

The reactor tick pipeline runs handlers in order: **revise → review → promote**. This ensures zero wasted ticks — if a planner finishes revising before the current tick, review dispatches immediately.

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

#### `planner.plan(repo, objective)` → Promise\<{planners, categoryId}\>

Dispatch the planning objective to all available planner agents. Finds the "Loreli" discussion category, renders the planner prompt with the objective, and sends to each agent.

The example below shows how `start_planning` triggers the planning workflow. The orchestrator coordinates agent lifecycle, while the planner package owns the planning logic:

```js
const result = await planner.plan('owner/repo', 'Build auth module');
// { planners: ['optimus-0'], categoryId: 'DIC_kwDO...' }
```

#### `planner.revise(repo)` → Promise\<Array\<{number, planner}\>\>

Handle discussions with `loreli:changes-requested` label. For each discussion needing revision, builds the planner prompt with the original discussion content and all reviewer feedback, then dispatches the planner to revise the discussion body and remove the label.

Runs FIRST in the tick pipeline. Returns an empty array if no discussions need revision.

#### `planner.review(repo)` → Promise\<{reviewer, discussions}\>

Dispatch unlabeled discussions (no `loreli:approved` or `loreli:changes-requested`) to a yin/yang-paired reviewer. The reviewer applies `loreli:approved` or `loreli:changes-requested` and posts a comment with reasoning.

Returns `{ reviewer: null, discussions: 0 }` when no reviewer can be determined.

#### `planner.promote(repo)` → Promise\<Array\<{number, title}\>\>

Convert approved discussions (with `loreli:approved` label) to real GitHub issues. Posts a closing comment linking to the new issue, then closes and locks the discussion.

#### `planner.escalate(repo, title, body, fallbackIdentity?)` → Promise\<{discussionId, categoryId}\>

Signal a concern or feature idea by creating a discussion in the Loreli category. The discussion enters the standard review → revise → approve → promote pipeline.

### Reactor Handlers

The planner registers three handlers with the orchestrator's reactor that run on every tick in this order:

```js
// Registered automatically via setup()
planner.reactor()
// → { revise: fn, review: fn, promote: fn }
```

### Events

The planner subscribes to no orchestrator events currently. All coordination happens through explicit method calls from the MCP tools layer.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `No planner agents available` | plan() called with no planner agents | Add a planner agent first |
| `Discussion category "Loreli" not found` | plan() called without the Loreli category | Enable GitHub Discussions and create the category in repo settings |
| `Cannot escalate without an identity` | escalate() called without agents or fallback identity | Add at least one agent before escalating |

## Scope Boundary

**In scope**: Plan dispatch, adversarial plan review, discussion revision, discussion promotion, planner prompt rendering.

**Out of scope**: Agent lifecycle, escalation UI (handled by MCP tools), discussion category creation (manual via GitHub settings).
