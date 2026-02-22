---
"loreli": minor
---

feat: harden prompt pipeline, cross-role prompt routing, and pre-PR quality gates

## What Changed

- `Workflow.renderFrom()` now accepts an optional third argument: `opts.role`.
  - Cross-role renders resolve custom prompts from the target role (`prompts.{role}`), not always the caller role.
  - Custom prompt cache is now per-role to prevent cross-role prompt contamination.
- Review and planner workflows now pass explicit role overrides for cross-role render paths:
  - Review forward path renders action prompts with `opts.role: "action"`.
  - Planner review path renders reviewer prompts with `opts.role: "reviewer"`.
- Prompt contracts were hardened:
  - Shared preamble now explicitly requires `AGENTS.md` repo-root preflight and treats it as authoritative policy.
  - Action prompt now requires `AGENTS.md` preflight and explicit verification completion before PR creation.
  - Reviewer prompt now has hard blocking criteria for missing functional tests and AI-slop patterns.
  - Planner and plan-reviewer prompts now require stronger testability specificity (bugfix regression coverage and feature coverage expectations).
- `pr` tool (`action: create`) gained quality-gate runtime behavior:
  - Config-driven pre-PR validation command blocks PR creation on failure.
  - Self-review two-step flow: first call returns diff/stat preview, second call requires `confirm: true`.
  - PR schema now includes `confirm` for self-review confirmation.
- Config contract expanded with documented defaults + validation:
  - `pr.validation.command`
  - `pr.selfReview.enabled`
  - Default posture is quality-first: `pr.validation.command` defaults to `npm test`, and `pr.selfReview.enabled` defaults to `true` (opt-out required).

## Modernization Check

- No new `&&` property-access chains were introduced.
- No intentional `||` defaults were introduced where `??` was required.
