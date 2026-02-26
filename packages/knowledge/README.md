# loreli/knowledge

Knowledge capture engine — the write path. Classifies review and plan feedback via LLM, detects recurring patterns across PRs and discussions, proposes promotions via GitHub Discussions with smart target suggestions, and applies approved promotions by creating action issues.

## Overview

The knowledge package closes the feedback loop in Loreli's agentic workflow. Review comments and plan verdict feedback are classified into categories via LLM, aggregated across PRs and discussions, and when recurring patterns emerge, promoted into permanent standards — AGENTS.md, custom prompts, or other configuration.

```text
classify → patterns → propose → [human approval] → apply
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

**`enabled`** — Master switch. When `false`, no `loreli:feedback` markers are posted during PR reviews (`forward()` in `loreli/review` checks this before calling `classify()`). Pattern detection and promotion reactors also check this flag before running.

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
