# PDR-007: Knowledge Capture

| Field | Value |
|-------|-------|
| **Priority** | P2 |
| **Status** | Implemented — Superseded by Loreli Context and Knowledge System |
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

1. **R1: Feedback aggregation** — Loreli must collect feedback across PRs and plan discussions into a queryable store. Feedback is captured via `loreli:feedback` markers posted as comments on PRs (from `forward()` in the review workflow) and on discussions (from `plan/verdict` when a reviewer issues `changes-requested`).

2. **R2: Pattern detection** — Loreli must identify recurring feedback patterns — feedback that appears in similar form across N or more reviews. The `patterns()` function in `loreli/knowledge` scans both PR comments and discussion comments for `loreli:feedback` markers, aggregating by category with a configurable threshold. Each ref carries a `type` discriminator (`'pr'` or `'discussion'`) for source tracking.

3. **R3: Promotion pipeline** — When a pattern is detected, Loreli proposes promoting it. Promotion targets include:
   - `AGENTS.md` — universal coding convention
   - `Planner prompt` (`.loreli/planner.md`) — planning standards
   - `Reviewer prompt` (`.loreli/review.md`) — review criteria
   - `Action prompt` (`.loreli/action.md`) — implementation guidance
   - `Risk prompt` (`.loreli/risk.md`) — risk assessment criteria
   - Lint rules — as a mechanical check (per PDR-006)
   - Golden principles — as a gardener-enforced invariant (per PDR-004)

   The `propose()` template pre-checks the most likely target based on feedback source distribution: discussion-dominated patterns suggest the planner prompt, PR-dominated patterns suggest the action prompt, and evenly mixed patterns suggest AGENTS.md. The human makes the final selection.

4. **R4: Human approval for promotions** — Promotions must not be automatic. Loreli proposes promotions as GitHub Discussions with checkboxes. The human checks **one** decision option (Approve or Reject) and **closes the discussion** to trigger the promotion pipeline. Closing without checking a box takes no action.

5. **R5: Promotion tracking** — Promoted patterns are traceable back to the review comments and plan discussions that originated them. The promotion discussion body lists all contributing refs with their type (`PR #N` or `Discussion #N`).

6. **R6: Feedback classification** — Review and plan feedback is classified by category (naming, architecture, testing, documentation, performance, security) using keyword heuristics in `classify()`. The `loreli:feedback` marker includes a `source` attribute (`'pr'` or `'plan'`) to distinguish feedback origin, enabling targeted promotion to the most appropriate artifact.

## Design Constraints

- **GitHub is the single source of truth**: The feedback store is a committed file in the target repo (e.g. `docs/feedback-log.json` or `docs/review-patterns.md`). Not stored in Loreli's session storage.
- **MCP tools are the agent interface**: Pattern detection and promotion happen through existing tools or a new `feedback` tool. Agents don't parse raw review JSON.
- **Cross-provider adversarial review**: Both yin and yang providers' feedback is captured. Cross-provider patterns (both providers flag the same issue) are higher-confidence signals.
- **Open source mindset**: The feedback aggregation format should be useful outside Loreli — a team could read `docs/review-patterns.md` manually and benefit.

## Proposed Solution

### Feedback capture

Feedback is captured from two sources via `loreli:feedback` markers:

**PR reviews** — `forward()` in `packages/review/src/index.js` classifies `REQUEST_CHANGES` review feedback using `classify()` from `loreli/knowledge` and posts a `loreli:feedback` marker as a scoped comment on the PR:

```html
<!-- loreli:feedback category="naming" confidence="0.67" provider="anthropic" source="pr" -->
```

**Plan verdicts** — The `plan/verdict` action in `packages/mcp/src/tools/github.js` classifies `changes-requested` verdict comments and posts a `loreli:feedback` marker as a discussion comment:

```html
<!-- loreli:feedback category="testing" confidence="0.67" provider="openai" source="plan" -->
```

The `source` attribute distinguishes the origin of feedback, enabling the promotion pipeline to suggest the most appropriate target file.

### Pattern detection

The `patterns()` function in `loreli/knowledge` scans both PR comments and discussion comments for `loreli:feedback` markers. It uses `hub.searchIssues()` for PRs and `hub.discussions()` (via the Loreli category) for discussions. Each matched marker is aggregated into category buckets with a type discriminator (`'pr'` or `'discussion'`).

When a category exceeds the configurable threshold (default 5), and cross-provider patterns lower the effective threshold by 1, the pattern is reported with its refs, providers, and type distribution.

### Promotion proposal

The `propose()` function creates a GitHub Discussion in the "Loreli" category with a `loreli:promotion` marker. The template includes:

1. **Mixed ref formatting** — refs are prefixed with `PR #N` or `Discussion #N` based on their type
2. **Smart target suggestion** — the most likely promotion target is pre-checked based on feedback source distribution
3. **Clear human instructions** — the Decision section explicitly tells the human to close the discussion after selecting an option

Example promotion discussion body:

```markdown
## Pattern

This review feedback appeared in 6 reviews:
- PR #42: "Use node: prefix for built-in imports"
- PR #47: "Please add the node: prefix"
- Discussion #100: "Plan should specify import conventions"
- Discussion #101: "Missing import standard in plan"
- PR #51: "Missing node: prefix on crypto import"
- PR #55: "Built-in imports should use the node: prefix"

**Category**: naming
**Providers**: anthropic (3), openai (3)

## Proposed Promotion

Select the promotion target (suggested target is pre-selected based on feedback source):

- [ ] AGENTS.md -- universal coding convention
- [ ] Planner prompt -- planning standards (.loreli/planner.md)
- [ ] Reviewer prompt -- review criteria (.loreli/review.md)
- [x] Action prompt -- implementation guidance (.loreli/action.md)
- [ ] Risk prompt -- risk assessment criteria (.loreli/risk.md)

> _Describe the rule or convention to promote here._

## Decision

Check **one** option below, then **close this discussion** to trigger the promotion pipeline.

- [ ] Approve -- apply this as a standard
- [ ] Reject -- this is a preference, not a standard

> Closing without checking a box takes no action. The discussion can be reopened to reconsider.
```

### Promotion execution

When a human approves the promotion by checking "Approve" and closing the discussion:

1. The `promotion-apply` reactor in `packages/mcp/src/tools/start.js` detects the closed discussion with an approved `loreli:promotion` marker
2. `apply()` in `loreli/knowledge` parses the selected target checkbox from the discussion body and maps it to a concrete file path (`AGENTS.md`, `.loreli/planner.md`, `.loreli/review.md`, `.loreli/action.md`, or `.loreli/risk.md`)
3. An action issue is created with the target file path, the promotion content, and a reference to the source discussion
4. An action agent picks up the issue and implements the change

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

1. **Feedback log size**: Over time, the number of `loreli:feedback` markers across PRs and discussions will grow. GitHub search limits may affect `patterns()` at scale. Pagination or a local index may be needed.

2. **Semantic vs keyword detection**: Currently uses keyword heuristics in `classify()`. Semantic similarity via LLM could improve accuracy but adds cost and non-determinism. The keyword approach is sufficient for the initial implementation.

3. **Cross-provider weight**: Resolved — patterns flagged by multiple providers lower the effective threshold by 1, leveraging Loreli's adversarial review model.

4. **Promotion targets**: Resolved — `propose()` provides a smart suggestion based on feedback source distribution (discussion-dominated → planner prompt, PR-dominated → action prompt, mixed → AGENTS.md). The human makes the final selection from all available targets.

5. **Feedback from HITL**: Human reviewers provide the highest-signal feedback. HITL feedback is captured through the same `loreli:feedback` marker mechanism when a human comment triggers a rework cycle. No special weighting is implemented yet.
