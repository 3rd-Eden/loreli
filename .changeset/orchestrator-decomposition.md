---
"@loreli/orchestrator": major
"@loreli/workflow": major
"@loreli/planner": major
"@loreli/action": major
"@loreli/review": major
"@loreli/workspace": major
"@loreli/test-utils": major
"@loreli/mcp": major
"@loreli/hub": minor
"@loreli/agent": patch
---

Decompose monolithic orchestrator into event-driven core + role-specific workflow packages.

## Breaking Changes

- **@loreli/mcp**: `orchestrator.js` removed from mcp package; replaced by `@loreli/orchestrator` + workflow packages
- **@loreli/hub**: `claim()`, `claimant()`, `signoff()` extracted to `@loreli/action` and `@loreli/review`

## New Packages

- **@loreli/orchestrator**: Generic agent lifecycle coordination via EventEmitter — spawn, shutdown, kill, reactor polling, stall detection
- **@loreli/workflow**: Abstract base class providing shared contract for role packages — agent filtering, prompt rendering, reactor registration
- **@loreli/planner**: Planning workflow — objective dispatch, adversarial review, draft promotion
- **@loreli/action**: Action workflow — issue claiming, work dispatch, one-shot relay, rework on human feedback
- **@loreli/review**: Review workflow — PR scanning, feedback forwarding, landing (merge/gate), stalemate escalation
- **@loreli/workspace**: Agent environment lifecycle — prepare, pathFor, create (git worktrees), clean, MCP config scaffolding
- **@loreli/test-utils**: Consolidated test infrastructure — shared helpers, factories, cleanup utilities

## Patches

- **@loreli/agent**: Fix `--mcp-config` test to create fixture file matching `existsSync` guard in `buildCommand`
