# loreli/risk

Risk assessment workflow for Loreli's orchestration pipeline. Extends the `Workflow` base class to manage risk agents — dispatching them for new PRs, reading their verdicts, and applying risk labels that gate reviewer dispatch in `loreli/review`.

## Research Findings

No existing npm packages perform LLM-driven PR risk assessment with label-based routing. This is domain-specific to Loreli's adversarial review model. Calibration techniques (file categorization, test coverage gap detection, numeric anchors, structured per-criterion scoring) were informed by the [PR Impact](https://github.com/ducdmdev/pr-impact) skill.

## How It Works

RiskWorkflow runs **before** ReviewWorkflow in the reactor chain. When a new PR appears from an action agent, the risk workflow:

1. **Assess** — Dispatches an opposing-provider risk agent with the PR's diff, file stats, aggregate stats, linked issue body, and planning objective.
2. **Verdict** — Reads the risk agent's verdict comment (posted via the `comment` MCP tool with `risk: true`). The comment tool applies the appropriate GitHub label as a side effect.
3. **Route** — Based on the verdict label:
   - `loreli:low-risk` — PR passes through to `ReviewWorkflow.scan()` for normal reviewer dispatch.
   - `loreli:medium-risk` — PR passes through with risk context attached to the reviewer prompt.
   - `loreli:critical-risk` — PR is escalated to HITL. No reviewer is dispatched.
   - `loreli:risk-unassessed` — Assessment failed (dispatch error, timeout, dead agent). Escalated to HITL as a fail-safe.

The contract between risk and review is **GitHub labels** — visible, auditable, and filterable. No shared in-memory state is needed.

### Fail-Safe Behavior

When risk assessment cannot complete (dispatch failure, stall timeout, or dead agent reap), the workflow applies `loreli:risk-unassessed` instead of `loreli:low-risk`. This ensures unassessed PRs are escalated to human review rather than silently passing through to automated review.

## Prompt Structure

The risk prompt (`prompts/risk.md`) uses a structured multi-step evaluation process:

### Step 0 — Evidence Sufficiency

Before any evaluation, the agent checks whether the diff and context are complete. Truncated diffs or missing context prevent LOW verdicts and may force CRITICAL when combined with destructive signals.

### Step 1 — File Categorization

Every changed file is classified into one of five categories:

| Category | Examples |
|----------|----------|
| **source** | `.js`, `.ts`, `.jsx`, `.tsx`, `.mjs`, `.cjs` (excluding tests) |
| **test** | Files in `test/`, `__tests__/`, or matching `*.test.*`, `*.spec.*` |
| **docs** | `.md`, `.mdx`, `README`, `CHANGELOG` |
| **config** | `package.json`, lock files, CI workflows, `Dockerfile`, `tsconfig.json` |
| **other** | Assets, generated files, data |

Tallies are referenced by subsequent criteria.

### Step 2 — Evaluate Criteria

Seven criteria are evaluated in order, each assigned a signal level:

| Level | Meaning |
|-------|---------|
| **none** | No concern detected |
| **minor** | Small signal, unlikely to affect verdict |
| **elevated** | Meaningful concern, contributes to MEDIUM |
| **severe** | Strong signal, contributes to CRITICAL or demands justification |

The criteria:

1. **Proportionality** — Are changes proportional to the objective? Calibration: >20 files = large, >500 lines = substantial, >1000 = outsized.
2. **Destructiveness** — Does the PR remove significant code without replacement?
3. **Infrastructure Impact** — Does it modify files with outsized blast radius (`package.json`, lock files, CI, `Dockerfile`, etc.)?
4. **Reversibility** — How difficult to undo?
5. **Scope Creep** — Changes unrelated to the issue?
6. **Documentation Gap** — Architectural changes without corresponding docs?
7. **Test Coverage Gap** — Source changes without corresponding test file changes? Zero test files alongside source changes = elevated at minimum.

### Hard Escalation Triggers

CRITICAL is assigned immediately when any of these hold:

1. Objective requests minor/docs-only work but PR is severely destructive or infrastructure-impacting.
2. Critical infrastructure/security files are removed without objective support.
3. Two or more criteria rated severe.
4. Evidence is incomplete with elevated/severe destructiveness or infrastructure risk.

### Step 3 — Structured Verdict

The agent posts a structured comment containing file category tallies, per-criterion signal levels with evidence, escalation triggers fired, and a verdict paragraph.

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
- Already have a risk label or `risk-unassessed` label
- Are currently being assessed (`_assessing` map)
- Were already assessed (`_assessed` set)

Returns early with an empty array when `review.skipRiskAssessment` is `true`.

When dispatch fails, the PR receives `loreli:risk-unassessed` (fail-safe) and is marked assessed so `ReviewWorkflow.scan()` can escalate to HITL.

#### `risk.verdict(repo)` → Promise\<Array\<{pr, level}\>\>

Check for risk verdicts on PRs being assessed. For each PR in `_assessing`:
- Looks for a comment with the `risk` marker
- Parses the `level` field (`LOW`, `MEDIUM`, `CRITICAL`)
- Kills the risk agent
- Moves the PR from `_assessing` to `_assessed`

If the stall timeout is exceeded without a verdict, the PR receives `loreli:risk-unassessed` (fail-safe) and is marked assessed with level `TIMEOUT`.

#### `risk.reap(repo)` → Promise\<void\>

Clean up stale risk assessments. Risk agents that die without posting a verdict leave PRs stuck in `_assessing`. This handler checks for dead agents (no longer in the orchestrator's agents map), marks their PRs as assessed, and applies `loreli:risk-unassessed` so `ReviewWorkflow.scan()` escalates to HITL. Without the fail-safe label, the PR would be assessed in memory but unlabeled on GitHub — permanently skipped by the review label gate.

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

## Label Contract

| Label | Applied By | Meaning | Review Routing |
|-------|-----------|---------|----------------|
| `loreli:low-risk` | Comment tool (agent verdict) | PR cleared | Normal reviewer dispatch |
| `loreli:medium-risk` | Comment tool (agent verdict) | PR cleared with concerns | Reviewer dispatch with risk context warning |
| `loreli:critical-risk` | Comment tool (agent verdict) | PR dangerous | Escalated to HITL, no reviewer |
| `loreli:risk-unassessed` | RiskWorkflow (fail-safe) | Assessment failed | Escalated to HITL, no reviewer |

## Errors

| Error | When | Resolution |
|-------|------|------------|
| Enlist failure | No opposing-provider backend available | PR labeled `risk-unassessed`; escalated to HITL |
| Dispatch failure | Context gathering (diff, files, issue) fails | Risk agent killed; PR labeled `risk-unassessed` |
| Stall timeout | Risk agent doesn't respond within stall timeout | PR labeled `risk-unassessed` with `TIMEOUT` level |

## Scope Boundary

**In scope**: Risk agent dispatch, verdict parsing, label routing, stale assessment cleanup, objective resolution, issue linkage parsing, fail-safe escalation for unassessed PRs.

**Out of scope**: Reviewer dispatch (review package), label application for verdicts (comment tool in mcp package), HITL escalation mechanics (review package).
