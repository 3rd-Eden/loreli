# PDR-007: Knowledge Capture

| Field | Value |
|-------|-------|
| **Priority** | P2 |
| **Status** | Draft |
| **Effort** | L |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Enforcing architecture and taste" / "Entropy and garbage collection" |

## Problem Statement

The Harness Engineering article describes a continuous feedback loop where human taste is captured and compounded: "Review comments, refactoring pull requests, and user-facing bugs are captured as documentation updates or encoded directly into tooling. When documentation falls short, we promote the rule into code." This creates a ratchet effect — each review insight makes all future agent work better, not just the current PR.

Loreli today has a rich review cycle: cross-provider adversarial review (`packages/review/src/index.js`), review feedback forwarding to action agents, multi-round iteration (up to `maxRounds`), and HITL feedback rework (`packages/action/src/index.js`). But all of this feedback is ephemeral — it lives in PR comments and review threads, consumed once by the action agent during rework, then effectively forgotten. The next task starts with the same prompts, the same AGENTS.md, and the same configuration. Lessons do not compound.

When a reviewer requests the same change across multiple PRs (e.g. "use the `node:` prefix for built-in imports"), that pattern is never promoted into documentation, lint rules, or agent instructions. Each review cycle rediscovers the same issue independently.

## Current State

### Review feedback flow (`packages/review/src/index.js`)

1. `scan()` — dispatches reviewer to PR with reviewer prompt
2. `forward()` — detects `REQUEST_CHANGES` review, renders action prompt with `reviewFeedback` context
3. Action agent addresses feedback, pushes changes
4. Reviewer re-dispatches for re-review
5. `land()` — merges on approval

Feedback content is in GitHub review bodies. The review workflow reads them for forwarding but never analyzes them for patterns.

### HITL feedback (`packages/action/src/index.js`, `rework()`)

When humans comment on HITL PRs, Loreli spawns a fresh agent with the feedback as context. The agent addresses it and re-requests review. Again, the feedback is consumed once and not captured.

### No pattern detection or promotion

- No aggregation of review feedback across PRs
- No mechanism to detect recurring themes
- No pipeline to promote patterns into docs, lint rules, or agent instructions
- No connection between review comments and `AGENTS.md` updates

## Requirements

1. **R1: Feedback aggregation** — Loreli must collect review feedback across PRs into a queryable store. This store must be repo-local (committed as a file or set of files) and version-controlled.

2. **R2: Pattern detection** — Loreli must be able to identify recurring review patterns — feedback that appears in similar form across N or more PRs. Detection can be LLM-assisted (semantic similarity) or keyword-based.

3. **R3: Promotion pipeline** — When a pattern is detected, Loreli must propose promoting it. Promotion targets include:
   - `AGENTS.md` or `docs/` — as a working agreement or design principle
   - Lint rules — as a mechanical check (per PDR-006)
   - Golden principles — as a gardener-enforced invariant (per PDR-004)
   - Prompt updates — as context injected into agent prompts

4. **R4: Human approval for promotions** — Promotions must not be automatic. Loreli proposes promotions (as issues or discussions); humans approve or reject. This ensures that idiosyncratic review preferences don't get encoded as universal rules.

5. **R5: Promotion tracking** — Promoted patterns must be traceable back to the review comments that originated them. This provides auditability and lets teams evaluate whether promotions are helping.

6. **R6: Feedback classification** — Review feedback must be classified by category (naming, architecture, testing, documentation, performance, security) to enable targeted promotion to the right artifact.

## Design Constraints

- **GitHub is the single source of truth**: The feedback store is a committed file in the target repo (e.g. `docs/feedback-log.json` or `docs/review-patterns.md`). Not stored in Loreli's session storage.
- **MCP tools are the agent interface**: Pattern detection and promotion happen through existing tools or a new `feedback` tool. Agents don't parse raw review JSON.
- **Cross-provider adversarial review**: Both yin and yang providers' feedback is captured. Cross-provider patterns (both providers flag the same issue) are higher-confidence signals.
- **Open source mindset**: The feedback aggregation format should be useful outside Loreli — a team could read `docs/review-patterns.md` manually and benefit.

## Proposed Solution

### Feedback capture in the review workflow

Extend `forward()` in `packages/review/src/index.js` to append review feedback to a feedback log:

```js
// In forward(), after detecting a REQUEST_CHANGES review:
await this.captureFeedback(repo, {
  pr: prNum,
  reviewer: tracking.reviewer,
  reviewerProvider: reviewerAgent?.identity?.provider,
  category: null, // classified later
  body: latest.body,
  timestamp: new Date().toISOString()
});
```

The feedback log is committed to the repo as `docs/feedback-log.json`:

```json
[
  {
    "pr": 42,
    "reviewer": "starscream-0",
    "provider": "anthropic",
    "body": "Use node: prefix for built-in imports...",
    "category": "naming",
    "timestamp": "2026-02-15T10:30:00Z",
    "promoted": null
  }
]
```

### Pattern detection via planner

After a configurable number of review entries (e.g. 10), the planner is dispatched with a pattern-detection objective:

1. Read `docs/feedback-log.json`
2. Identify clusters of similar feedback (LLM-assisted via `orchestrator.sample()`)
3. For each cluster above N occurrences, create a promotion proposal

Promotion proposals are GitHub Discussions in the "Loreli" category with the label `loreli:promotion`:

```markdown
# Promotion: Require node: prefix for built-in imports

## Pattern

This review comment appeared in 4 PRs:
- PR #42: "Use node: prefix for built-in imports"
- PR #47: "Please add the node: prefix to path and fs imports"
- PR #51: "Missing node: prefix on crypto import"
- PR #55: "Built-in imports should use the node: prefix"

## Proposed Promotion

**Target**: Lint rule (`.loreli/rules.json`)
**Rule**:
```json
{
  "id": "node-prefix",
  "pattern": "^import .+ from '(fs|path|os|crypto|...)'",
  "remediation": "Add 'node:' prefix to built-in module imports."
}
```

## Decision

- [ ] Approve promotion to lint rule
- [ ] Approve promotion to AGENTS.md
- [ ] Reject — preference, not standard
```

### Promotion execution

When a human (or plan reviewer) approves the promotion:

1. A gardening PR is created that adds the rule to the appropriate target
2. The feedback log entries are updated with `"promoted": "lint-rule-node-prefix"`
3. Future reviews benefit from the mechanical check

### New MCP tool: `feedback`

```js
feedback: {
  title: 'Feedback',
  description: 'Capture or query review feedback patterns.',
  schema: {
    type: 'object',
    properties: {
      action: { enum: ['capture', 'patterns', 'promote'] },
      body: { type: 'string' },     // For capture
      category: { type: 'string' }  // For capture
    }
  }
}
```

### Config extension (`loreli.yml`)

```yaml
feedback:
  enabled: false                  # Opt-in
  threshold: 5                    # Occurrences before pattern detection
  categories:                     # Classification categories
    - naming
    - architecture
    - testing
    - documentation
    - performance
    - security
```

## Alternatives Considered

1. **Manual pattern tracking** — Have humans read through PR comments and manually update AGENTS.md. Rejected: the article explicitly describes this as the approach that doesn't scale. The whole point is automating the capture-detect-promote pipeline.

2. **LLM-only detection** — Use an LLM to analyze all review comments in real-time and suggest rules. Rejected: expensive, non-deterministic, and produces false positives. The threshold-based approach with human approval gates provides better signal.

3. **Immediate promotion** — Automatically add rules when patterns are detected. Rejected: risks encoding reviewer preferences as universal rules. Human approval is essential for quality.

4. **External analytics tool** — Use a third-party tool (e.g. LinearB, Swarmia) to analyze review patterns. Rejected: external tools don't integrate with the promotion pipeline and violate the single-source-of-truth principle.

## Dependencies

- **Depends on**: PDR-003 (knowledge architecture provides `docs/` as the destination for promoted patterns)
- **Enhanced by**: PDR-004 (gardener can execute promotions), PDR-006 (architecture enforcement provides lint rules as a promotion target)

## Effort Estimate

**L** — Requires feedback capture in the review workflow, feedback log format, LLM-assisted pattern detection, promotion discussion creation, promotion execution pipeline, new MCP tool, and config. Estimated 1-2 weeks.

## Open Questions

1. **Feedback log size**: Over time, the feedback log will grow large. Should old entries be archived or pruned? What retention policy makes sense?

2. **Semantic vs keyword detection**: Should pattern detection use semantic similarity (LLM) or keyword matching? Semantic is more flexible but expensive and non-deterministic.

3. **Cross-provider weight**: Should patterns flagged by both providers carry more weight than single-provider patterns? This would leverage Loreli's adversarial review model.

4. **Promotion targets**: The proposal lists lint rules, AGENTS.md, golden principles, and prompt updates. Should there be a priority order, or should the planner decide per pattern?

5. **Feedback from HITL**: Human reviewers provide the highest-signal feedback. Should HITL feedback be weighted higher than agent review feedback in pattern detection?
