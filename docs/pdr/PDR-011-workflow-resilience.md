# PDR-011: Workflow Resilience

| Field | Value |
|-------|-------|
| **Priority** | P1 |
| **Status** | Draft |
| **Effort** | L |
| **Source** | [Attractor Specification](https://github.com/strongdm/attractor/blob/main/attractor-spec.md) — DOT-based pipeline runner for multi-stage AI workflows |

## Problem Statement

The Attractor specification describes a pipeline execution engine with serializable checkpoints after every node, per-node retry policies with exponential backoff, a formal Outcome model for structured success/failure reporting, context fidelity modes for managing LLM context windows, per-stage model selection via a CSS-like stylesheet, typed event streams for observability, and configurable parallel execution with join policies. It is a thorough design document for what a resilient AI workflow orchestration layer looks like.

Loreli today has none of these. The orchestration layer — the reactor loop, workflow handlers, and agent coordination — is fragile in ways that are invisible during happy-path operation but surface under real production conditions: process crashes, transient GitHub API failures, context window exhaustion, and multi-hour sessions.

This PDR captures 8 gaps identified by comparing Loreli's shipped code against the Attractor spec. The gaps cluster around one theme: the orchestration layer lacks resilience. State is volatile, failures are terminal, outcomes are inferred rather than reported, context degrades across handoffs, model selection is coarse, the workflow is rigid, observability is minimal, and concurrent work has no formal coordination policy.

## Current State

### In-memory workflow state

Every workflow package holds critical coordination state in instance variables that exist only in process memory:

**ReviewWorkflow** (`packages/review/src/index.js`, lines 42-60):
- `_watched` — Map of PR numbers to `{ agent, reviewer, rounds, dispatchedAt }` tracking objects
- `_completed` — Set of PR numbers that have been finalized (merged, failed, gated)
- `_evictedRounds` — Map preserving round counts for evicted reviewers

**ActionWorkflow** (`packages/action/src/index.js`, lines 43-52):
- `_dispatching` — Boolean guard preventing overlapping dispatch runs
- `_relaying` — Set of agent names currently in an active relay

**PlannerWorkflow** (`packages/planner/src/index.js`):
- `_reviewing` — Current reviewer identity lock
- `_inflight` — Set of in-flight discussion numbers

If the MCP server process crashes (OOM, uncaught exception, `kill -9`), all of this state is lost. Session storage (`~/.loreli/sessions/`) persists agent identity and role for graceful shutdown, but workflow progress is not checkpointed. On restart, the reactor must re-discover everything from GitHub — but round counters reset, relay operations are abandoned, the `_dispatching` guard resets (risking duplicate claims), and agent subprocess crashes go undetected for up to 30 minutes (3x stall timeout).

### No orchestration-level retry

The only retry in the system is hub-level HTTP 429 backoff (3 attempts in `packages/hub/src/github.js`). At the orchestration layer, every failure is terminal:

- **Agent spawn** (`packages/orchestrator/src/index.js` line 108): error propagates, comprehensive rollback of completed steps, but no retry of the spawn itself.
- **Issue claim** (`packages/action/src/index.js` line 229): `scoped.comment()` failure propagates to `_dispatch()` catch block, logged, no retry.
- **Relay** (`packages/action/src/index.js` line 200): 15-minute timeout posts partial output as a comment, no retry of the relay or PR creation.
- **PR creation** (`packages/action/src/index.js`): `scoped.propose()` failure is logged, relay continues without a PR.
- **Merge** (`packages/review/src/index.js` lines 571-593): 405 (not mergeable) or 409 (conflict) permanently removes the PR from `_watched` and adds it to `_completed` — the PR is abandoned with a "needs human attention" comment. There is no "fix conflict and retry" path.

### No structured outcome protocol

Agents communicate exclusively through GitHub side effects. Action agents post comments, push commits, and open PRs. Reviewers submit GitHub reviews (APPROVE or REQUEST_CHANGES). Planners post discussion comments. The orchestrator infers outcomes by polling GitHub:

- "Did a PR appear on the expected branch?" — agent probably finished
- "Did a review come in?" — reviewer probably responded
- "Has activity stopped?" — agent is probably stalled (or thinking)

The orchestrator emits only 3 EventEmitter events (`spawned`, `removed`, `stall`). There is no `completed`, `failed`, `retrying`, or `progress` event. There is no structured status format.

### Context gaps between roles

Each role handoff drops information that was available to the preceding role:

**Planner to Action**: The `promote()` method in `packages/planner/src/index.js` creates an issue from the approved discussion body. The action agent receives the issue title and body via the `action.md` template. Lost: discussion comments (revision history), reviewer feedback that shaped the plan, blocker resolution context.

**Action to Reviewer**: The reviewer prompt (`packages/review/prompts/reviewer.md` line 44) receives `{{issue}}` which resolves to `pr.body` — the PR description, typically "Closes #N". The linked issue's acceptance criteria and full body are not in the prompt. The reviewer must independently call the `read` tool to discover what the action agent was working toward. The template instructs "Review this PR against the acceptance criteria in the linked issue" (line 61) but does not provide those criteria.

**Reviewer to Action (feedback loop)**: The `forward()` method (`packages/review/src/index.js` lines 480-494) passes only the latest review body as `comments: [{ body: latest.body }]`. File-level inline review comments are not forwarded. Previous review rounds are not included. The action agent sees only the most recent review body without the cumulative context of the feedback loop.

### Single model for all roles

`packages/config/src/defaults.js` line 13 defines one global model: `model: 'balanced'`. The orchestrator's `enlist()` method (`packages/orchestrator/src/index.js` line 331) passes `model: this.cfg?.get?.('model')` to the factory for every agent regardless of role. The `add_agent` MCP tool accepts a model override, but the reactor's auto-spawn always uses the global value. There is no per-role model configuration. Planners, action agents, and reviewers all use the same model tier.

**Addressed**: Per-role model selection is now supported via `workflows.{role}.model` (see R5).

### Fixed workflow order

The reactor handler chain is registered at start in `packages/mcp/src/tools/start.js` (lines 238-269):

1. Review handlers: `scan`, `forward`, `land` (lines 239-244)
2. Planner handlers: `unblock`, `revise`, `review`, `promote`, `link` (lines 247-252)
3. Action handlers: `dispatch` (lines 255-260)
4. Global: `reap` (lines 265-269)

This order is fixed at code level. `loreli.yml` cannot change the handler set, order, or enable/disable individual handlers. There is no mechanism for a repository to define a review-only workflow (skip planning) or a plan-only workflow (no action dispatch). Every started repository runs the full handler chain.

### Limited observability

`packages/log/src/index.js` provides file-only Winston logging (JSON format, no console transport). The orchestrator emits 3 events via Node's EventEmitter:

- `spawned` — `{ name, role, provider }`
- `removed` — `{ name, reason, agent }`
- `stall` — `{ name, elapsed, severity }`

Only the ActionWorkflow subscribes to any event (`removed` → `reassign()`). There is no event bus for external consumers. No typed workflow events (dispatch started, claim succeeded, review submitted, merge completed). No metrics counters. No event streaming API. The e2e test monitor (`e2e/monitor.js`) tails the log file — it is a debugging tool, not an observability system.

### No parallel execution policies

The action workflow assigns issues to agents via round-robin (`packages/action/src/index.js`). Multiple agents work concurrently, each on a different issue and branch. The claim protocol (first-comment-wins) prevents duplicate assignment. But there is no formal coordination policy: no "wait for all agents to finish before proceeding," no "accept the first successful result," no fan-out/fan-in semantics. The global `reap()` kills dormant agents when no open loreli issues or PRs remain — this is the only join-like behavior, and it is implicit.

## Requirements

1. **R1: Workflow state checkpointing** — Critical workflow state (`_watched`, `_completed`, `_dispatching`, `_relaying`, `_reviewing`, `_inflight`, round counters) must survive process crashes. State must be checkpointed to persistent storage after each mutation. On restart, the reactor must hydrate from the checkpoint rather than re-discovering from GitHub.

2. **R2: Orchestration-level retry with backoff** — Transient failures at the orchestration layer (spawn, claim, relay, PR creation, merge) must be retried with configurable backoff policies. Permanent failures (authentication errors, invalid arguments) must fail immediately. Each operation must classify its failures as retryable or terminal.

3. **R3: Structured outcome protocol** — The orchestrator must emit typed events for all workflow state transitions: dispatch, claim, relay start/complete, review submitted, merge attempted, merge succeeded/failed, agent completed/failed. Events must include structured payloads (operation, status, agent, duration, failure reason) suitable for programmatic consumption.

4. **R4: Context enrichment across role handoffs** — Each role prompt must include the relevant upstream context. The reviewer prompt must include the linked issue body and acceptance criteria, not just the PR body. The feedback loop must forward inline file-level comments alongside the review body. The action prompt for promoted plans must include the discussion revision summary.

5. **R5: Per-role model configuration** — `loreli.yml` must support per-role model selection so planners, action agents, and reviewers can use different model tiers. The auto-spawn path (`enlist()`) must respect role-specific model configuration. The global `model` key remains the fallback.

6. **R6: Workflow handler configurability** — `loreli.yml` must support enabling or disabling individual reactor handlers per repository. Repositories that do not use planning must be able to skip planner handlers. Repositories that want review-only must be able to disable action dispatch.

7. **R7: Structured event emission** — The orchestrator and workflow packages must emit typed events beyond the current 3 (`spawned`, `removed`, `stall`). At minimum: `dispatch`, `claimed`, `relay_started`, `relay_completed`, `review_submitted`, `merge_attempted`, `merge_completed`, `merge_failed`, `tick_completed`. Events must be consumable by external tools via a documented interface.

8. **R8: Parallel execution policies** — When multiple agents work concurrently, the orchestrator must support configurable join behavior: `wait_all` (default — reap only when all work is done), `first_success` (accept the first successful PR and reassign others), or `k_of_n` (proceed after K of N agents succeed). The policy must be configurable in `loreli.yml`.

## Design Constraints

- **GitHub is the single source of truth**: Checkpoints persist to session storage or the filesystem under `~/.loreli/`, not to GitHub. GitHub remains the durable record of work artifacts (issues, PRs, reviews). Checkpoints are operational state that accelerates restart — not a replacement for GitHub-based state discovery.
- **MCP tools are the agent interface**: Outcome events are emitted by the orchestrator and workflow packages, not by agents. Agents continue to communicate through GitHub via MCP tools. The outcome protocol is an orchestrator-side observability mechanism.
- **No mocks**: Tests for retry policies must exercise real failure scenarios (e.g. hub calls that return 409). Tests for checkpointing must verify actual file persistence and hydration.
- **Open source mindset**: Retry policies, event emission, and checkpoint serialization should be extracted into focused utility packages if their scope warrants reuse.
- **Idempotent start**: Checkpoint hydration on restart must be idempotent — re-running start with an existing checkpoint must produce the same state as the original session.

## Proposed Solution

### R1: Checkpoint store

Extend `loreli/session` (or create a sibling `loreli/checkpoint`) that serializes workflow state after each mutation:

```js
// After any _watched mutation in ReviewWorkflow:
await this.checkpoint.save('review', {
  watched: Object.fromEntries(this._watched),
  completed: [...this._completed],
  evictedRounds: Object.fromEntries(this._evictedRounds)
});

// On start hydration:
const state = await this.checkpoint.load('review');
if (state) {
  this._watched = new Map(Object.entries(state.watched));
  this._completed = new Set(state.completed);
  this._evictedRounds = new Map(Object.entries(state.evictedRounds));
}
```

Storage location: `~/.loreli/sessions/<id>/checkpoint/<workflow>.json`. Atomic writes (temp file + rename) to prevent corruption on crash.

### R2: Retry policies

Create a `retry` utility (in `loreli/orchestrator` or a new `loreli/retry` package) with preset policies:

```js
import { retry } from 'loreli/retry';

// In review land():
await retry(
  async function merge() { await this.hub.merge(repo, prNum, { method }); },
  { policy: 'standard', classify: classifyGitHubError }
);

// classify determines retryable vs terminal:
function classifyGitHubError(err) {
  if (err.status === 409) return 'retryable';  // conflict — may resolve after rebase
  if (err.status === 405) return 'terminal';    // not mergeable — structural problem
  if (err.status >= 500) return 'retryable';    // server error
  return 'terminal';
}
```

Preset policies follow Attractor's model: `none` (1 attempt), `standard` (5 attempts, 200ms initial, 2x backoff), `patient` (3 attempts, 2s initial, 3x backoff). Jitter applied by default.

### R3: Event emission

Extend the orchestrator's EventEmitter surface. Each workflow emits events through `this.orchestrator.emit()`:

```js
// In action _dispatch():
this.orchestrator.emit('dispatch', { agent: agent.identity.name, issue: issue.number, repo });

// In action claim():
this.orchestrator.emit('claimed', { agent: identity.name, issue: number, repo });

// In review land():
this.orchestrator.emit('merge_completed', { pr: prNum, method, repo });
// or
this.orchestrator.emit('merge_failed', { pr: prNum, error: err.message, repo });
```

### R4: Context enrichment

Enrich the reviewer prompt by fetching the linked issue body before rendering:

```js
// In review scan(), before dispatching:
const issueMatch = pr.body?.match(/(?:Closes|Fixes|Resolves)\s+#(\d+)/i);
if (issueMatch) {
  const issue = await this.hub.issue(repo, Number(issueMatch[1]));
  templateVars.pullRequest.linkedIssue = {
    number: issue.number,
    title: issue.title,
    body: issue.body
  };
}
```

Update `reviewer.md` to include `{{#pullRequest.linkedIssue}}` section with the issue's acceptance criteria.

For the feedback loop, extend `forward()` to include file-level inline comments from the review, not just the review body.

### R5: Per-role model config

**Addressed** by the workflows consolidation. `loreli.yml` schema:

```yaml
model: balanced               # Global fallback (existing)
workflows:                    # Per-role config (new)
  action:
    model: balanced
    maxAgents: 3
  reviewer:
    model: balanced
    maxAgents: 2
  risk:
    model: fast
    maxAgents: 3
    skip: false
  planner:
    model: powerful
    maxAgents: 1
```

In `enlist()`:

```js
const model = this.cfg?.get?.(`workflows.${role}.model`) ?? this.cfg?.get?.('model');
```

### R6: Handler enable/disable

Extend `loreli.yml` schema:

```yaml
workflow:
  handlers:
    planner: false     # Disable all planner handlers
    action: true       # Default
    review: true       # Default
```

In start, skip handler registration for disabled workflow groups:

```js
if (ctx.config?.get?.('workflow.handlers.review') !== false && ctx.review && ctx.orchestrator) {
  const handlers = ctx.review.reactor();
  for (const [name, handler] of Object.entries(handlers)) {
    ctx.orchestrator.register(name, handler);
  }
}
```

### R7: Event taxonomy

Minimum event set with structured payloads:

| Event | Payload | Emitter |
|-------|---------|---------|
| `dispatch` | `{ agent, issue, repo }` | ActionWorkflow |
| `claimed` | `{ agent, issue, repo }` | ActionWorkflow |
| `relay_started` | `{ agent, issue, repo }` | ActionWorkflow |
| `relay_completed` | `{ agent, issue, repo, pr }` | ActionWorkflow |
| `review_submitted` | `{ reviewer, pr, event, repo }` | ReviewWorkflow |
| `merge_attempted` | `{ pr, method, repo }` | ReviewWorkflow |
| `merge_completed` | `{ pr, method, repo }` | ReviewWorkflow |
| `merge_failed` | `{ pr, error, repo }` | ReviewWorkflow |
| `plan_created` | `{ planner, discussion, repo }` | PlannerWorkflow |
| `plan_promoted` | `{ discussion, issue, repo }` | PlannerWorkflow |
| `tick_completed` | `{ handlers, duration, repo }` | Orchestrator |

### R8: Join policies

Extend `loreli.yml`:

```yaml
parallel:
  policy: wait_all          # wait_all | first_success | k_of_n
  k: 1                      # For k_of_n: how many must succeed
```

Implement in `reap()` and the action workflow. `first_success`: when any agent's PR is merged, reassign remaining agents. `k_of_n`: track merge count and reassign after threshold.

## Alternatives Considered

1. **Adopt Attractor wholesale** — Build the full Attractor spec as a pipeline engine inside Loreli. Rejected: Attractor orchestrates steps within a single pipeline (micro); Loreli orchestrates agents across GitHub (macro). The architectural mismatch would require rewriting the action workflow, agent lifecycle, and backend interfaces. The gaps identified here can be addressed as targeted improvements to the existing architecture.

2. **GitHub as checkpoint store** — Store workflow state in GitHub (e.g. issue comments, PR metadata, or a dedicated repo). Rejected: adds API call overhead to every state mutation, hits rate limits under concurrent agents, and couples operational state to the collaboration layer. Filesystem checkpoints under `~/.loreli/` are faster and sufficient.

3. **External event bus (Redis, NATS)** — Use an external message broker for event distribution. Rejected: adds infrastructure dependency. Node's EventEmitter with file-based event logging is sufficient for the current scale. An external bus can be added later if consumption patterns demand it.

4. **Agent-side outcome reporting** — Have agents report structured outcomes via a new MCP tool. Rejected: agents already communicate through GitHub (comments, PRs, reviews). Adding a parallel outcome channel fragments the communication model. The orchestrator should infer and emit outcomes from GitHub events it already observes, enriched with structured event payloads.

5. **Full model stylesheet (CSS-like)** — Implement Attractor's CSS selector model for per-node model assignment. Rejected: Loreli has 3 roles, not arbitrary pipeline nodes. A simple `models:` map in `loreli.yml` is sufficient. The stylesheet abstraction adds complexity without proportional value at this scale.

## Dependencies

- **Independent of**: All other PDRs — can be implemented standalone
- **Overlaps with**: PDR-005 (long-running tasks) — checkpoint/resume complements stall detection for crash recovery during long sessions; PDR-008 (metrics and evaluation) — structured events (R3/R7) provide the event stream that metrics would aggregate; PDR-009 (non-blocking merge) — merge retry (R2) is a superset of PDR-009's merge retry proposal

## Effort Estimate

**L** — 8 requirements spanning orchestrator, all 3 workflow packages, config schema, session/checkpoint storage, and prompt templates. Requirements are individually small (S-M each) but the breadth is wide. Recommended implementation order: R3/R7 (events — enables observability immediately), R1 (checkpoint — highest impact on resilience), R2 (retry — reduces failure rate), R4 (context enrichment — prompt-level change), R5 (model config — schema change), R6 (handler config — start change), R8 (join policies — least urgent). Estimated 2-3 weeks.

## Open Questions

1. **Checkpoint granularity**: Should checkpoints be per-workflow (3 files) or a single unified checkpoint? Per-workflow is simpler and avoids cross-workflow locking, but a unified checkpoint ensures consistency across workflows during a single tick.

2. **Retry scope for merge conflicts**: When a merge fails with 409 (conflict), should the retry policy attempt a rebase before retrying? Or should it treat conflicts as a "needs human attention" escalation? Automated rebase risks introducing merge errors.

3. **Event persistence**: Should emitted events be written to a log file (append-only JSONL) in addition to the in-memory EventEmitter? File-based events would survive crashes and enable post-hoc analysis, but add I/O overhead per event.

4. **Context enrichment token cost**: Fetching and embedding the linked issue body in the reviewer prompt adds tokens. For large issues with lengthy acceptance criteria, this could consume significant context window. Should there be a size threshold above which the issue body is summarized rather than included verbatim?

5. **Join policy interaction with HITL**: When `parallel.policy` is `first_success` and `merge.hitl` is true, should the remaining agents be killed when the first PR reaches the human gate, or only after the human actually merges? Early kill saves resources; late kill provides fallback if the human rejects the first PR.

6. **Handler granularity**: Should `workflow.handlers` disable at the workflow level (`planner: false` disables all 5 planner handlers) or at the individual handler level (`promote: false` disables only promotion)? Workflow-level is simpler; handler-level is more flexible.
