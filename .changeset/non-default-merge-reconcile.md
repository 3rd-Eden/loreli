---
"loreli": patch
---

fix: reconcile linked issue closure after non-default-branch merges

## Behavior Changes

- `review.land()` now performs post-merge linked-issue reconciliation when a PR merges into a branch that is not the repository default branch.
- For these non-default-base merges, Loreli parses GitHub closing keywords (`Closes #N`, `Fixes #N`, `Resolves #N`) from the PR body and explicitly closes any referenced issues that are still open.
- Default-branch merges keep relying on native GitHub auto-close behavior.

## Standards Compliance Summary

- Persisted config keys introduced: none
- Persisted config keys removed: none
- Config precedence/default contract changes: none

## Modernization Check

- No new `&&` property-access chains introduced.
- No new `||` defaults introduced where `??` is required.
- Null-safe access patterns in touched logic preserved.
