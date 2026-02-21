# loreli/risk

Risk assessment workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage risk agents — dispatching them for new PRs, reading their verdicts, and applying risk labels that gate reviewer dispatch in `loreli/review`.

## Research Findings

No existing npm packages perform LLM-driven PR risk assessment with label-based routing. This is domain-specific to Loreli's adversarial review model.

## How It Works

RiskWorkflow runs **before** ReviewWorkflow in the reactor chain. When a new PR appears from an action agent, the risk workflow:

1. **Assess** — Dispatches an opposing-provider risk agent with the PR's diff, file stats, linked issue body, and planning objective.
2. **Verdict** — Reads the risk agent's verdict comment (posted via the `comment` MCP tool with `risk: true`). The comment tool applies the appropriate GitHub label as a side effect.
3. **Route** — Based on the verdict label:
   - `loreli:low-risk` — PR passes through to `ReviewWorkflow.scan()` for normal reviewer dispatch.
   - `loreli:medium-risk` — PR passes through with risk context attached to the reviewer prompt.
   - `loreli:critical-risk` — PR is escalated to HITL. No reviewer is dispatched.

The contract between risk and review is **GitHub labels** — visible, auditable, and filterable. No shared in-memory state is needed.

## API Reference

### `RiskWorkflow` (extends Workflow)

```js
import { RiskWorkflow } from 'loreli/risk';

const risk = new RiskWorkflow(orchestrator, hub);
```

#### Static Properties

| Property | Value | Description |
|----------|-------|-------------|
| `role` | `'risk'` | Agent role this workflow manages |
| `template` | `prompts/risk.md` | Mustache template for risk assessment prompts |

### Methods

#### `risk.assess(repo)` → Promise\<Array\<{pr, agent}\>\>

Scan for new PRs from action agents and dispatch risk agents. Skips PRs that:
- Already have a risk label (previously assessed)
- Are currently being assessed (`_assessing` map)
- Were already assessed (`_assessed` set)

Returns early with an empty array when `review.skipRiskAssessment` is `true`.

When enlisting a risk agent fails, the PR is marked as assessed so `ReviewWorkflow.scan()` can proceed without the risk gate blocking it.

#### `risk.verdict(repo)` → Promise\<Array\<{pr, level}\>\>

Check for risk verdicts on PRs being assessed. For each PR in `_assessing`:
- Looks for a comment with the `risk` marker
- Parses the `level` field (`LOW`, `MEDIUM`, `CRITICAL`)
- Kills the risk agent
- Moves the PR from `_assessing` to `_assessed`

If the stall timeout is exceeded without a verdict, the PR is marked as assessed with level `TIMEOUT`.

#### `risk.reap(repo)` → Promise\<void\>

Clean up stale risk assessments. Risk agents that die without posting a verdict leave PRs stuck in `_assessing`. This handler checks for dead agents (no longer in the orchestrator's agents map), marks their PRs as assessed, and applies a fallback `loreli:low-risk` label so `ReviewWorkflow.scan()` can proceed. Without the fallback label, the PR would be assessed in memory but unlabeled on GitHub — permanently skipped by the review label gate.

#### `risk.closesIssue(body)` → number|null

Extract the first "Closes #N" or "Fixes #N" issue number from a PR body.

#### `risk.objective(repo, childNumber)` → Promise\<string\>

Resolve the planning objective from the parent issue by finding the parent via `loreli:parent` label and sub-issue linkage.

### Reactor Handlers

```js
risk.reactor()
// → { 'risk-hydrate': fn, assess: fn, verdict: fn, 'risk-reap': fn }
```

These must be registered **before** review handlers in the orchestrator so labels are applied before `scan()` checks for them.

### Internal State

| Property | Type | Description |
|----------|------|-------------|
| `_assessing` | `Map<number, {riskAgent, dispatchedAt}>` | PRs currently awaiting a risk verdict |
| `_assessed` | `Set<number>` | PRs that have completed risk assessment |

## Configuration

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `review.skipRiskAssessment` | `boolean` | `false` | When `true`, disables the risk workflow entirely. `assess()` returns early and `ReviewWorkflow.scan()` skips the label gate. |

## Prompt Template

The risk prompt (`prompts/risk.md`) provides the risk agent with:
- The original planning objective
- The linked issue body
- PR metadata (number, title, branch, author)
- File change stats (filename, status, additions, deletions)
- Unified diff

The agent posts its verdict using the `comment` MCP tool with `risk: true` and the appropriate `level`. The comment tool applies the `loreli:{level}-risk` label automatically.

## Errors

| Error | When | Resolution |
|-------|------|------------|
| Enlist failure | No opposing-provider backend available | PR marked as assessed; review proceeds without risk gate |
| Dispatch failure | Context gathering (diff, files, issue) fails | Risk agent killed; PR marked as assessed |
| Stall timeout | Risk agent doesn't respond within stall timeout | PR marked as assessed with `TIMEOUT` level |

## Scope Boundary

**In scope**: Risk agent dispatch, verdict parsing, label routing, stale assessment cleanup, objective resolution, issue linkage parsing.

**Out of scope**: Reviewer dispatch (review package), label application (comment tool in mcp package), HITL escalation mechanics (review package).
