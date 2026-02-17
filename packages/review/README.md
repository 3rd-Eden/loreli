# loreli/review

Review workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage reviewer agents — PR scanning, review feedback forwarding, merge/gate landing, stalemate escalation, and the signoff protocol.

## Research Findings

No existing npm packages cover adversarial cross-provider PR review with automated merge gating. This is domain-specific to Loreli's yin/yang agent model.

## API Reference

### `ReviewWorkflow` (extends Workflow)

```js
import { ReviewWorkflow } from 'loreli/review';

const review = new ReviewWorkflow(orchestrator, hub);
```

#### Static Properties

| Property | Value | Description |
|----------|-------|-------------|
| `role` | `'reviewer'` | Agent role this workflow manages |
| `template` | `prompts/reviewer.md` | Mustache template for PR reviewer prompts (PR-only — plan review uses dedicated templates in `loreli/planner`) |

### Methods

#### `review.scan(repo)` → Promise\<Array\<{pr, reviewer}\>\>

Scan for new PRs created by action agents and dispatch opposing-provider reviewers. Uses branch naming convention (`{agentName}/issue-{number}`) to match PRs to agents.

#### `review.forward(repo)` → Promise\<Array\<{pr, action}\>\>

Poll for `REQUEST_CHANGES` reviews on tracked PRs and relay feedback to the action agent. Enforces `maxRounds` escalation.

#### `review.land(repo)` → Promise\<Array\<{pr, merged, gated}\>\>

Detect approved reviews and auto-merge or trigger human gate. Requires cross-provider approval — same-provider approval is not sufficient.

#### `review.gate(repo, pr)` → Promise\<{gatedAt, reviewers}\>

Activate the human merge gate for a PR. Requests review from configured humans, kills active agents, and records the gate timestamp.

#### `review.signoff(repo, number, identity, role)` → Promise\<void\>

Post an approval comment using the hub's scoped identity.

### Reactor Handlers

The review workflow registers three handlers with the orchestrator's tick loop:

```js
review.reactor()
// → { scan: fn, forward: fn, land: fn }
```

These are called sequentially on every tick to drive the PR lifecycle.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `No reviewers configured for human gate` | gate() called without human reviewers | Configure reviewers in loreli.yml |

## Scope Boundary

**In scope**: PR scanning, review dispatch, feedback forwarding, merge landing, human gate, stalemate escalation, signoff protocol, reviewer prompt rendering.

**Out of scope**: Issue claiming (action package), planning (planner package), agent lifecycle (orchestrator).
