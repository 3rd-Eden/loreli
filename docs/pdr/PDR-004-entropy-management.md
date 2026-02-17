# PDR-004: Entropy Management

| Field | Value |
|-------|-------|
| **Priority** | P1 |
| **Status** | Draft |
| **Effort** | L |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Entropy and garbage collection" |

## Problem Statement

The Harness Engineering article describes entropy as an inevitable consequence of agent-generated code: "Codex replicates patterns that already exist in the repository — even uneven or suboptimal ones. Over time, this inevitably leads to drift." Their initial solution — 20% of the human team's time manually cleaning "AI slop" — did not scale. Instead, they encoded "golden principles" directly into the repository and built a recurring cleanup process: background Codex tasks scan for deviations, update quality grades, and open targeted refactoring PRs. Most of these PRs are reviewable in under a minute and auto-merged. This functions as garbage collection — continuous small technical debt payments that prevent compounding.

Loreli today has no entropy management. The orchestrator's stall detection (`packages/orchestrator/src/index.js`, `monitor()`) handles stuck agents, and the global reap (`reap()`) stops dormant agents when no work remains. But nothing addresses codebase entropy: duplicated patterns, drifted conventions, stale documentation, or accumulating technical debt. Each agent starts fresh from the current codebase state and may replicate or amplify existing inconsistencies. Quality degrades silently as throughput increases.

## Current State

### Stall detection and reap (`packages/orchestrator/src/index.js`)

- 3-tier stall detection: nudge (1x timeout), warning (2x), kill (3x)
- Global `reap()`: stops dormant agents when no open loreli issues or PRs remain
- These handle agent lifecycle, not codebase quality

### Agent roles (`planner`, `action`, `reviewer`)

Three roles exist. None has a "maintenance" or "cleanup" mandate:
- **Planner**: creates plans from objectives, promotes to issues
- **Action**: claims issues, implements work, creates PRs
- **Reviewer**: reviews PRs adversarially, approves or requests changes

### Review prompts (`packages/review/prompts/reviewer.md`)

The reviewer checks correctness, docs, tests, performance, security, and DX. But it reviews individual PRs — it never assesses the codebase holistically or tracks quality trends over time.

### Configuration (`packages/config/src/defaults.js`)

No config keys related to quality grades, golden principles, gardening cadence, or cleanup schedules.

## Requirements

1. **R1: Golden principles artifact** — Target repos must have a place to encode opinionated, mechanical rules that keep the codebase consistent. Bootstrap should scaffold a `docs/golden-principles.md` (or similar) that lists the project's invariants. These are not style guides — they are enforceable, scannable rules.

2. **R2: Gardener agent role** — Loreli must support a `gardener` role that can be dispatched to scan the codebase for deviations from golden principles and open targeted fix-up PRs.

3. **R3: Scoped, small PRs** — Gardener PRs must be small and focused: one deviation per PR, with a clear title and body explaining what was fixed and why. This ensures they are reviewable in under a minute.

4. **R4: Quality grade tracking** — Quality grades (per PDR-003) must be updatable by the gardener after scanning. The gardener assesses the current state, updates grades, and commits the changes.

5. **R5: Configurable cadence** — The gardening cycle must be configurable: after every N merges, on a timer, or manually triggered. `loreli.yml` must support a `gardening` section.

6. **R6: Deduplication** — The gardener must not open duplicate PRs for the same deviation. It must check for existing open gardening PRs before creating new ones.

7. **R7: Auto-merge for gardening PRs** — When configured (`gardening.auto_merge: true`), gardening PRs that pass CI and have no reviewer objections should be auto-merged after a configurable delay, bypassing the full adversarial review cycle.

8. **R8: Scope limits** — The gardener must have configurable scope limits: max files per PR, max PRs per cycle, and directories to include/exclude. This prevents the gardener from overwhelming the review queue.

## Design Constraints

- **GitHub is the single source of truth**: Golden principles live in the target repo. Quality grades live in the target repo. Gardening PRs are standard GitHub PRs with loreli labels.
- **Cross-provider adversarial review**: Gardening PRs can use a lighter review process (auto-merge or single-reviewer) since they are small, mechanical fixes. The full yin/yang review is overkill for renaming a variable.
- **Open source mindset**: The gardening infrastructure should be generic enough to work independently of Loreli's orchestration — a standalone `loreli garden` CLI command would be valuable.
- **Themed identity**: Gardener agents get themed identities like any other agent, maintaining the attribution and traceability model.

## Proposed Solution

### New role: `gardener`

Add `gardener` as a fourth agent role alongside `planner`, `action`, `reviewer`. The gardener reuses the existing agent infrastructure (identity, backend, workspace, session) but has a distinct prompt template and workflow.

#### Gardener workflow (`packages/gardener/`)

```
packages/gardener/
  src/index.js        — GardenerWorkflow extends Workflow
  prompts/
    gardener.md       — Gardener prompt template
  test/
    index.test.js
  README.md
```

#### Workflow lifecycle

1. **Trigger**: A gardening cycle is triggered via `start_gardening` MCP tool, on a timer (configurable), or after N merges (tracked by the review workflow's `land()` handler).

2. **Scan**: The gardener reads `docs/golden-principles.md` and the current codebase. Its prompt instructs it to identify deviations — one deviation per finding.

3. **Fix**: For each deviation, the gardener creates a branch, makes the fix, and opens a PR using the existing `pr` tool. The branch name follows a `gardener-{name}/fix-{slug}` convention.

4. **Grade**: After scanning, the gardener updates `docs/QUALITY.md` with current assessments and commits the changes.

5. **Dedup**: Before creating a PR, the gardener checks for existing open PRs with the `loreli:gardener` label targeting the same file/pattern. If found, it skips.

#### Config schema extension (`loreli.yml`)

```yaml
gardening:
  enabled: false              # Opt-in
  cadence: "after_merge"      # "after_merge", "timer", "manual"
  interval: 3600000           # ms (for timer cadence)
  merge_threshold: 5          # Number of merges before gardening (for after_merge)
  auto_merge: true            # Auto-merge gardening PRs after CI passes
  auto_merge_delay: 3600000   # ms to wait before auto-merging (1 hour)
  scope:
    include: ["src/", "lib/"] # Directories to scan
    exclude: ["vendor/"]      # Directories to skip
    max_prs: 5                # Max PRs per gardening cycle
    max_files: 3              # Max files changed per PR
```

#### Golden principles format

```markdown
# Golden Principles

These rules are enforced by the gardener. Each principle is a specific,
mechanical rule that can be verified by scanning code.

## Naming

- [ ] File names use lowercase-hyphen convention: `my-component.js`, not `myComponent.js`
- [ ] Exported functions use camelCase; classes use PascalCase

## Structure

- [ ] No file exceeds 500 lines
- [ ] Shared utilities live in `src/utils/`; no hand-rolled helpers in feature directories
- [ ] All imports use the `node:` prefix for built-in modules

## Data

- [ ] All external data is validated at the boundary (Zod, JSON Schema, or equivalent)
- [ ] No YOLO-style property access on unvalidated objects

## Testing

- [ ] Every public function has at least one test
- [ ] Tests live beside the code they exercise with `.test.js` suffix
```

### Integration with existing workflows

- **Review `land()` handler**: After merging a PR, increment a counter. When the counter reaches `gardening.merge_threshold`, dispatch a gardening cycle.
- **New MCP tool `start_gardening`**: Manually trigger a gardening cycle. Uses the same bootstrap/add_agent/dispatch pattern as planning and work.
- **Label tracking**: Gardening PRs get `loreli:gardener` label for filtering and dedup.

## Alternatives Considered

1. **Human-driven cleanup sprints** — Dedicate time to manual cleanup periodically. Rejected: the article explicitly describes this as the approach that "didn't scale." 20% of team time on cleanup is expensive and inconsistent.

2. **Linter-only enforcement** — Rely on CI linters to catch deviations. Rejected: linters catch violations but don't fix them. The gardener both identifies and resolves deviations, creating a closed loop. (PDR-006 covers linter enforcement as a complementary mechanism.)

3. **Reviewer mandate** — Require reviewers to flag entropy issues during PR review. Rejected: reviewers focus on the PR's correctness, not the surrounding codebase's health. Adding entropy-scanning to reviews would slow down the review cycle and bloat reviewer prompts.

4. **Post-merge hooks** — Run a script after every merge that checks for common issues. Rejected: scripts can detect but not fix. The gardener can both detect and open PRs with fixes.

## Dependencies

- **Depends on**: PDR-003 (knowledge architecture provides `docs/golden-principles.md` and `docs/QUALITY.md`)
- **Enhanced by**: PDR-008 (metrics tracking can surface entropy trends), PDR-009 (non-blocking merge for gardening PRs)

## Effort Estimate

**L** — Requires a new `loreli/gardener` package, prompt template, config schema extension, integration with the review workflow's merge counter, a new MCP tool, and dedup logic. Estimated 1-2 weeks.

## Open Questions

1. **Gardener backend**: Should the gardener use a specific backend (one-shot Codex is well-suited for small focused fixes) or be configurable like other roles?

2. **Golden principles format**: Should principles be plain markdown checkboxes (human-readable) or structured YAML/JSON (machine-parseable)? Checkboxes are simpler to author; structured data enables programmatic scanning.

3. **Auto-merge safety**: Auto-merging gardening PRs reduces human burden but risks merging incorrect changes. Should auto-merge require CI to pass, or is label-based approval sufficient?

4. **Cross-repo consistency**: If an org has 50 repos using Loreli, should golden principles be shared (via a template repo or org-level config) or per-repo? Shared principles reduce drift across projects.

5. **Gardener vs reviewer conflict**: If a gardener opens a PR that a reviewer rejects, what happens? Should the gardener respect rejections and stop retrying, or should it escalate?
