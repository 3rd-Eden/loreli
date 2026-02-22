---
"loreli": minor
---

feat: single-side orchestration fallback and topology-guarded E2E suites

## Behavior Changes

- `orchestrator.scale()` now prefers opposite-side `reviewer`/`risk` providers but falls back to same-side spawning when runtime topology is single-side.
- `review.demand()` and `review.scan()` now treat same-side reviewers as valid in single-side mode, while preserving strict opposite-side pairing in dual-side mode.
- `review.land()` now enforces:
  - opposite-side approval when dual-side capability exists,
  - same-side approval when only one side exists, with distinct reviewer/action identities required.
- `planner.review()` now prefers opposite-side reviewer enlistment and falls back to same-side enlistment when opposite side is unavailable.
- `start` environment reporting now derives review strategy from detected side capability (`dual` vs `single`) instead of historical provider assumptions.

## E2E Topology Split

- E2E tests are split into explicit suites:
  - `e2e/single/*.test.js`
  - `e2e/multi/*.test.js`
- New shared topology guard (`skipForTopology`) in `e2e/shared/helpers.js`:
  - single suite runs only when exactly one side is detected
  - multi suites run only when two or more sides are detected
  - no backends detected -> suite self-skips with prerequisites message
- New scripts:
  - `pnpm e2e` (runs both directories; incompatible suites self-skip)
  - `pnpm e2e:single` (runs single-suite files)
  - `pnpm e2e:multi` (runs multi-suite files)

## Standards Compliance Summary

- Persisted config keys introduced: none
- Persisted config keys removed: none
- Config precedence/default contract changes: none

## Modernization Check

- No new `&&` property-access chains introduced.
- No new `||` defaults introduced where `??` is required.
- Existing null-safe patterns (`?.`, `??`) preserved in touched logic.
