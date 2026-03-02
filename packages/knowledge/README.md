# loreli/knowledge

Knowledge capture engine — the write path. Classifies review and plan feedback via LLM, detects recurring patterns across PRs and discussions, and formats patterns into planning objectives for downstream tools.

## Overview

The knowledge package closes the feedback loop in Loreli's agentic workflow. Review comments and plan verdict feedback are classified into categories via LLM, aggregated across PRs and discussions, and when recurring patterns emerge, converted to objectives via `objective()` and routed through `planner.plan()`.

```text
classify → patterns → objective → planner.plan()
```

Feedback is captured from two sources:

- **PR reviews** — `forward()` in `loreli/review` classifies `REQUEST_CHANGES` feedback and posts a `loreli:feedback` marker with `source="pr"` on the PR.
- **Plan verdicts** — The `plan/verdict` action classifies `changes-requested` feedback and posts a `loreli:feedback` marker with `source="plan"` on the discussion.

All classification is LLM-powered via `loreli/classify`. Both `classify()` and `classifyRefs()` delegate to on-disk prompt templates — there are no regex heuristics or keyword fallbacks.

## API Reference

### `classify(feedback, opts)`

Categorize feedback text into a category via LLM. Delegates to `loreli/classify` using the `feedback` prompt template, which defines six categories: naming, architecture, testing, documentation, performance, security.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `feedback` | `string` | Review or verdict comment text. |
| `opts.backends` | `BackendRegistry` | **Required.** Backend registry for LLM classification. |
| `opts.config` | `Config` | Config instance for model/timeout resolution. |

**Returns:** `Promise<{ category: string, confidence: number }>`

- `category` — One of: `naming`, `architecture`, `testing`, `documentation`, `performance`, `security`.
- `confidence` — `0.0` to `1.0` as returned by the LLM. Defaults to `0.8` when the LLM omits it.

**Throws:** When `backends` is missing or the LLM call fails. Callers must wrap in `try/catch`.

The following example classifies a review comment about naming conventions:

```js
import { classify } from 'loreli/knowledge';

const { category, confidence } = await classify(
  'The naming convention should follow camelCase for consistency',
  { backends: backendRegistry }
);
// category: 'naming', confidence: 0.85
```

### `extractRefs(comments)`

Extract unique `#N` references from discussion comment bodies.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `comments` | `Array<{ body: string }>` | Discussion comments. |

**Returns:** `number[]` — Unique referenced numbers.

### `classifyRefs(comments, refs, opts)`

Classify extracted references as blockers or informational via LLM. Delegates to `loreli/classify` using the `blocker` prompt template, which performs per-reference classification — each ref is individually classified as either a blocking dependency or an informational reference.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `comments` | `Array<{ body: string, author?: string }>` | Discussion comments containing the refs. |
| `refs` | `number[]` | Extracted reference numbers from `extractRefs()`. |
| `opts.backends` | `BackendRegistry` | **Required.** Backend registry for LLM classification. |
| `opts.config` | `Config` | Config instance for model/timeout resolution. |

**Returns:** `Promise<{ blockers: number[], references: number[] }>`

Returns immediately with empty arrays when `refs` is empty (no LLM call made).

**Throws:** When `backends` is missing or the LLM call fails. Callers must wrap in `try/catch`.

The following example classifies references from a plan discussion where `#5` is a blocker and `#6` is informational:

```js
import { classifyRefs, extractRefs } from 'loreli/knowledge';

const comments = [
  { body: 'Blocked by #5', author: 'reviewer' },
  { body: 'See #6 for context', author: 'reviewer' }
];
const refs = extractRefs(comments);
const result = await classifyRefs(comments, refs, { backends: backendRegistry });
// { blockers: [5], references: [6] }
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

### `objective(pattern)`

Formats a detected feedback pattern into a planning objective string. Embeds a `loreli:feedback` marker so downstream tools can auto-detect the feedback category.

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `pattern` | `object` | Pattern object from `patterns()` with `category`, `count`, `refs` fields. |

**Returns:** `string` — Multi-line string containing the marker, a description of what to update, refs, and suggested target file.

The following example detects patterns, formats each as an objective, and passes it to the planner:

```js
import { patterns, objective } from 'loreli/knowledge';

const found = await patterns(hub, repo, { threshold: 5 });
for (const pattern of found) {
  const text = objective(pattern);
  await planner.plan(repo, text, { feedbackCategory: pattern.category });
}
```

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

**`enabled`** — Master switch. When `false`, no `loreli:feedback` markers are posted during PR reviews (`forward()` in `loreli/review` checks this before calling `classify()`). Pattern detection reactors also check this flag before running.

**`threshold`** — The minimum number of `loreli:feedback` markers in a single category before `patterns()` reports it as a recurring pattern. Cross-provider consensus (multiple LLM providers flagging the same category) lowers the effective threshold by 1.

**`categories`** — The six categories that `classify()` can return. These are defined in the `feedback.md` prompt template in `loreli/classify`:

| Category | What it captures |
|----------|------------------|
| `naming` | Naming convention violations and style inconsistencies |
| `architecture` | Structural concerns, module boundaries, coupling issues |
| `testing` | Missing tests, inadequate coverage, testing methodology |
| `documentation` | Missing or incomplete documentation |
| `performance` | Performance issues, optimization opportunities |
| `security` | Security vulnerabilities, credential exposure, auth issues |

To modify categories, edit the `feedback.md` prompt template in `packages/classify/prompts/`.

## Errors

| Error | Cause | Resolution |
|-------|-------|------------|
| `classify() requires a backends instance` | No `backends` option provided to `classify()` or `classifyRefs()`. | Pass a `BackendRegistry` instance from the orchestrator. |
| LLM timeout / network error | The `oneshot()` call failed. | Check backend availability. Callers should wrap in `try/catch` and degrade gracefully. |
| `category: not implemented` | Hub instance lacks the `category()` method. | Ensure the hub is a `GitHubHub` instance, not the base stub. |
| `discussions: not implemented` | Hub instance lacks the `discussions()` method. | Same as above. |
| Non-fatal catch blocks | Individual PR/discussion comment fetches may fail due to permissions or rate limits. | Patterns are still reported from successful fetches. Check GitHub token scopes if patterns seem incomplete. |
