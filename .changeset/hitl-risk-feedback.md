---
"loreli": major
---

feat: add HITL-first risk review, feedback learning, and new session state names

## Breaking Changes

- Session state now uses `awaiting_hitl` instead of `awaiting_human`.
- Session payloads and API data now use `hitlAt` instead of `gatedAt`.
- Repository config should use `merge.hitl` instead of the legacy `merge.gate` contract.
- The default `watch.maxRounds` value is now `7`, allowing more autonomous revision cycles before escalation.

## Summary

- Add first-class risk assessment workflow and `loreli/risk` package integration ahead of reviewer dispatch.
- Standardize human review flow on Human In The Loop (HITL) across MCP tools, session state, docs, and scaffolding.
- Add `hitl.timeout` stale-review handling so long-idle HITL items can be re-pinged and labeled stale.
- Add structured feedback capture plus `feedback.*` config so repeated review comments can be promoted into new planning work.
- Add `feedback.hitl` to require human approval for all or selected categories of feedback-driven PRs.

## Standards Compliance Summary

- Persisted config keys introduced:
  - `hitl.timeout`
  - `feedback.enabled`
  - `feedback.threshold`
  - `feedback.categories`
  - `feedback.hitl`
- Persisted config keys removed:
  - `merge.gate` from the documented config contract
- Config precedence/default contract changes:
  - feedback-driven PRs can now independently trigger HITL via `feedback.hitl`

## Modernization Check

- No new `&&` property-access chains introduced.
- No intentional `||` defaults introduced where `??` is required.
