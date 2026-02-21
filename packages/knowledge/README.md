# loreli/knowledge

Knowledge capture engine — the write path. Classifies review and plan feedback, detects recurring patterns across PRs and discussions, proposes promotions via GitHub Discussions with smart target suggestions, and applies approved promotions by creating action issues.

## Overview

The knowledge package closes the feedback loop in Loreli's agentic workflow. Review comments and plan verdict feedback are classified into categories, aggregated across PRs and discussions, and when recurring patterns emerge, promoted into permanent standards — AGENTS.md, custom prompts, or other configuration.

```text
classify → patterns → propose → [human approval] → apply
```

Feedback is captured from two sources:

- **PR reviews** — `forward()` in `loreli/review` classifies `REQUEST_CHANGES` feedback and posts a `loreli:feedback` marker with `source="pr"` on the PR.
- **Plan verdicts** — The `plan/verdict` action classifies `changes-requested` feedback and posts a `loreli:feedback` marker with `source="plan"` on the discussion.

## API Reference

### `classify(feedback, opts?)`

Categorize feedback text into a category using keyword heuristics. Each category has a set of regex patterns (see [Configuration](#configuration) for the full list). The text is scored against every allowed category, and the highest-scoring category wins.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `feedback` | `string` | Review or verdict comment text. |
| `opts.categories` | `string[]` | Restrict classification to only these categories. When provided, categories not in this list are never scored — even if the text contains matching keywords. Defaults to all six built-in categories. |

**Returns:** `{ category: string, confidence: number }`

- `category` — The highest-scoring category from the allowed set. When no keywords match anything, defaults to `documentation`.
- `confidence` — `0` to `1`. Each keyword match adds `1/3` to confidence (capped at `1.0`). Zero means no keywords matched.

The following example classifies a review comment about naming conventions:

```js
import { classify } from 'loreli/knowledge';

const { category, confidence } = classify(
  'The naming convention should follow camelCase for consistency'
);
// category: 'naming', confidence: 0.67
```

When categories are restricted, matching keywords outside the allowed set are ignored. This is how the `feedback.categories` config restricts what gets captured during PR reviews:

```js
classify('Missing test coverage', { categories: ['naming', 'security'] });
// category: 'naming' (or 'security'), confidence: 0
// 'testing' keywords match but 'testing' is not in the allowed list
```

### `patterns(hub, repo, opts?)`

Scan `loreli:feedback` markers across PR comments and discussion comments to detect recurring patterns above a configurable threshold.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `hub` | `object` | Hub instance with `searchIssues`, `comments`, `category`, `discussions`, and `discussionComments` methods. |
| `repo` | `string` | `"owner/name"` repository. |
| `opts.threshold` | `number` | Minimum occurrences to report a pattern. Default: `5`. |
| `opts.category` | `string` | Filter to a specific category. |

**Returns:** `Promise<Array<Pattern>>`

Each pattern has the shape:

```ts
{
  summary: string,
  category: string,
  count: number,
  fingerprint: string,
  providers: Record<string, number>,
  refs: Array<{
    ref: string,
    type: 'pr' | 'discussion',
    excerpt: string,
    provider: string
  }>
}
```

The `type` discriminator on each ref distinguishes whether the feedback originated from a PR review (`source="pr"`) or a plan verdict (`source="plan"`).

Cross-provider patterns (multiple providers flagging the same category) lower the effective threshold by 1.

### `propose(hub, repo, pattern)`

Create a promotion discussion for a detected pattern. The discussion is created in the repo's "Loreli" discussion category with a `loreli:promotion` marker and a structured template.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `hub` | `object` | Hub instance with `category` and `discuss` methods. |
| `repo` | `string` | `"owner/name"` repository. |
| `pattern` | `Pattern` | A pattern object from `patterns()`. |

**Returns:** `Promise<{ number: number, id: string, url: string }>`

The generated discussion body includes:

1. **Smart target suggestion** — The most likely promotion target is pre-checked based on feedback source distribution:
   - Discussion-dominated feedback suggests the **Planner prompt** (`.loreli/planner.md`)
   - PR-dominated feedback suggests the **Action prompt** (`.loreli/action.md`)
   - Evenly mixed feedback suggests **AGENTS.md**
2. **Mixed ref formatting** — Refs are prefixed with `PR #N` or `Discussion #N` based on their type.
3. **Clear human instructions** — The Decision section tells the human to check one option and close the discussion to trigger the promotion pipeline.

Available promotion targets:

| Target | File Path | Use Case |
|--------|-----------|----------|
| AGENTS.md | `AGENTS.md` | Universal coding convention |
| Planner prompt | `.loreli/planner.md` | Planning standards |
| Reviewer prompt | `.loreli/review.md` | Review criteria |
| Action prompt | `.loreli/action.md` | Implementation guidance |
| Risk prompt | `.loreli/risk.md` | Risk assessment criteria |

### `apply(hub, repo, promotion)`

Execute an approved promotion by creating an action issue. Parses the selected target checkbox from the promotion discussion body and includes the concrete file path in the issue.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `hub` | `object` | Hub instance with `open` method. |
| `repo` | `string` | `"owner/name"` repository. |
| `promotion.summary` | `string` | Pattern summary for the issue title. |
| `promotion.discussion` | `number` | Source discussion number. |
| `promotion.body` | `string` | Full promotion discussion body (used to extract the selected target). |

**Returns:** `Promise<{ number: number, url: string }>`

The created issue includes a `## Target` section with `**Target file**` pointing to the concrete path (e.g., `.loreli/action.md`), a `## Change` section with the promotion body, and a `## Reference` linking back to the discussion.

If no target checkbox is checked, defaults to `AGENTS.md`.

### `extractRefs(comments)`

Extract unique `#N` references from discussion comment bodies.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `comments` | `Array<{ body: string }>` | Discussion comments. |

**Returns:** `number[]` — Unique referenced numbers.

### `classifyRefs(comments, refs)`

Classify extracted references as blockers or informational using keyword heuristics (e.g., "blocked by #N", "depends on #N").

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `comments` | `Array<{ body: string, author?: string }>` | Discussion comments containing the refs. |
| `refs` | `number[]` | Extracted reference numbers from `extractRefs()`. |

**Returns:** `{ blockers: number[], references: number[] }`

## Feedback Marker Format

The `loreli:feedback` marker is an HTML comment embedded in PR or discussion comments:

```html
<!-- loreli:feedback category="testing" confidence="0.67" provider="openai" source="plan" -->
```

| Attribute | Description |
|-----------|-------------|
| `category` | Classification category (naming, architecture, testing, documentation, performance, security). |
| `confidence` | Classification confidence from `0.00` to `1.00`. |
| `provider` | LLM provider that generated the feedback (e.g., `openai`, `anthropic`). |
| `source` | Feedback origin: `pr` (PR review) or `plan` (plan verdict). |

## Human Approval Workflow

1. **Detection** — The `knowledge` reactor in `start.js` calls `patterns()` each tick. When a category crosses the threshold, `propose()` creates a promotion discussion.
2. **Review** — Repo maintainers receive a GitHub notification. The discussion shows the recurring pattern with PR/discussion references, cross-provider consensus, and a suggested promotion target.
3. **Decision** — The human checks one of: `[x] Approve` or `[x] Reject`, then **closes the discussion**.
4. **Execution** — The `promotion-apply` reactor detects the closed, approved discussion and calls `apply()`, which creates an action issue targeting the selected file. An action agent picks up the issue and implements the change.

## Configuration

```yaml
# loreli.yml
feedback:
  enabled: true
  threshold: 5
  categories:
    - naming
    - architecture
    - testing
    - documentation
    - performance
    - security
```

### How each setting affects the system

**`enabled`** — Master switch. When `false`, no `loreli:feedback` markers are posted during PR reviews (`forward()` in `loreli/review` checks this before calling `classify()`). Plan verdict classification in `plan/verdict` does not check this flag because the MCP tool context lacks config access. Pattern detection and promotion reactors also check this flag before running.

**`threshold`** — The minimum number of `loreli:feedback` markers in a single category before `patterns()` reports it as a recurring pattern. A pattern with 4 occurrences in a system configured with `threshold: 5` is invisible to the promotion pipeline. Cross-provider consensus (multiple LLM providers flagging the same category) lowers the effective threshold by 1, so a cross-provider pattern needs only 4 occurrences at the default threshold.

**`categories`** — The list of categories that `classify()` is allowed to score against during PR review feedback capture. This acts as a **gate at the capture stage**: removing a category from this list means PR review feedback matching that category will never produce a `loreli:feedback` marker, which transitively means `patterns()` will never detect patterns in that category from PRs, and `propose()` will never create a promotion discussion for it.

The six built-in categories and what they detect:

| Category | Keywords | What it captures |
|----------|----------|------------------|
| `naming` | name, rename, prefix, convention, camelCase | Naming convention violations and style inconsistencies |
| `architecture` | architect, structure, module, package, refactor, decouple | Structural concerns, module boundaries, coupling issues |
| `testing` | test, coverage, assert, fixture, TDD, mock | Missing tests, inadequate coverage, testing methodology |
| `documentation` | docs, document, README, JSDoc, comment, explain | Missing or incomplete documentation |
| `performance` | perform, optimize, slow, memory, N+1, cache | Performance issues, optimization opportunities |
| `security` | secure, secret, token, auth, vulnerable, inject | Security vulnerabilities, credential exposure, auth issues |

Categories cannot be extended via config — the keyword patterns are hardcoded in `KEYWORDS`. To add a new category, add an entry to `KEYWORDS` in `packages/knowledge/src/index.js` and include it in the `feedback.categories` default in `packages/config/src/defaults.js`.

Plan verdict classification (`plan/verdict` in `packages/mcp/src/tools/github.js`) uses all hardcoded categories regardless of the config list, because the MCP tool context does not have access to the orchestrator config. This means plan feedback is always classified against all six categories even if the config restricts PR feedback to a subset.

## Errors

| Error | Cause | Resolution |
|-------|-------|------------|
| `category: not implemented` | Hub instance lacks the `category()` method. | Ensure the hub is a `GitHubHub` instance, not the base stub. |
| `discussions: not implemented` | Hub instance lacks the `discussions()` method. | Same as above. |
| Non-fatal catch blocks | Individual PR/discussion comment fetches may fail due to permissions or rate limits. | Patterns are still reported from successful fetches. Check GitHub token scopes if patterns seem incomplete. |
