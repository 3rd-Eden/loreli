# loreli/review

Review workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage reviewer agents — PR scanning, review feedback forwarding, merge/HITL landing, stalemate escalation, and the signoff protocol.

## Research Findings

No existing npm packages cover adversarial cross-provider PR review with automated merge gating. This is domain-specific to Loreli's yin/yang agent model.

## Risk Gate

ReviewWorkflow's `scan()` uses a **label gate** to wait for risk assessment before dispatching reviewers. The `loreli/risk` package runs first in the reactor chain, applying `loreli:low-risk`, `loreli:medium-risk`, or `loreli:critical-risk` labels to each PR. Only PRs with a risk label pass through to reviewer dispatch.

- **No risk label** — PR is skipped (still awaiting risk assessment).
- **`loreli:low-risk`** — Normal reviewer dispatch.
- **`loreli:medium-risk`** — Reviewer dispatched with risk context attached to the prompt.
- **`loreli:critical-risk`** — PR added to `_completed` immediately; HITL escalation is handled by `loreli/risk`.

Setting `review.skipRiskAssessment: true` in `loreli.yml` disables the label gate entirely.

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

Scan for new PRs created by action agents and dispatch opposing-provider reviewers. Uses branch naming convention (`{agentName}/issue-{number}`) to match PRs to agents. Requires a risk label on the PR unless `skipRiskAssessment` is true.

The `demand()` signal only counts reviewers that can be paired with an existing action agent (opposing side). A same-side reviewer does not count as supply, ensuring `scale()` continues to signal deficit until a correctly-sided reviewer is available.

#### `review.forward(repo)` → Promise\<Array\<{pr, action}\>\>

Poll for `REQUEST_CHANGES` reviews on tracked PRs and relay feedback to the action agent. Enforces `maxRounds` escalation.

#### `review.land(repo)` → Promise\<Array\<{pr, merged, gated}\>\>

Detect approved reviews and auto-merge or trigger HITL. Requires cross-provider approval — same-provider approval is not sufficient.

#### `review.hitl(repo, pr)` → Promise\<{hitlAt, reviewers}\>

Activate Human In The Loop (HITL) for a PR. Requests review from configured humans, kills active agents, and records the HITL timestamp.

#### `review.signoff(repo, number, identity, role)` → Promise\<void\>

Post an approval comment using the hub's scoped identity.

### Reactor Handlers

The review workflow registers four handlers with the orchestrator's tick loop:

```js
review.reactor()
// → { scan: fn, forward: fn, land: fn, 'review-reap': fn }
```

These are called sequentially on every tick to drive the PR lifecycle. Risk handlers (`loreli/risk`) must be registered **before** review handlers so labels are applied before `scan()` checks for them.

### Foreign Reviewer Eviction

When `scan()` detects a PR tracked by a reviewer not in the local orchestrator's agents map, it uses the proof-of-life protocol before evicting:

1. **Locally removed?** — If the reviewer is in `orchestrator._removed`, evict immediately (killed by our stall detection).
2. **Proof-of-life check** — For truly foreign reviewers, `_checkForeignReviewer()` runs the orchestrator-scoped protocol:
   - Check for a proof-of-life request from **this** orchestrator (matched by `sessionId`). If found, resolve it: alive → active, expired → release.
   - Check for **any** request (from a dead predecessor). If found and expired, post a fresh request from this orchestrator instead of evicting — the agent deserves a chance to respond to the new owner.
   - If no request exists, check recent activity. If stale, post a new request.
3. **Evict or wait** — Only releases the tracking entry when the current orchestrator's own proof-of-life request expires with no response.

This prevents reviewer duplication when multiple orchestrators watch the same repository. A restarted orchestrator sees existing review claims on GitHub and verifies liveness before reclaiming.

### Release Markers

Every eviction path in `scan()` posts a `review-release` marker comment on the PR via `_releaseReviewer()`. This marker is critical for preventing the hydrate-evict loop: without it, `hydrate()` would re-discover the old `review-claim` on the next tick and re-add the entry to `_watched`, causing scan to evict again — forever.

`hydrate()` checks for a `review-release` marker after the `review-claim` for the same agent. If found, the claim is considered invalidated and the PR is skipped.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| `No reviewers configured for HITL` | hitl() called without human reviewers | Configure reviewers in loreli.yml |

## Scope Boundary

**In scope**: PR scanning (with risk label gate), review dispatch, feedback forwarding, merge landing, HITL, stalemate escalation, signoff protocol, reviewer prompt rendering.

**Out of scope**: Risk assessment (risk package), issue claiming (action package), planning (planner package), agent lifecycle (orchestrator).
