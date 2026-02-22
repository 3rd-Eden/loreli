---
"loreli": patch
---

fix: add config-based repo fallback for repo-scoped MCP tools

## Summary

- Added top-level `repo` config key support (`owner/name`) in `loreli/config`.
- Added `Config.loadLocal(path?)` to load local `loreli.yml` without Hub access.
- MCP server now initializes a baseline `Config` during startup and uses it to seed `ctx.repo` before `start`.
- Added shared repo resolution helper for MCP tools.
- Repo-scoped tools now resolve repo via `ctx.repo` first, then `ctx.config.get('repo')`:
  - `context`
  - `start`
  - `start_planning`
  - `start_work`
  - `hitl`
  - `watch`
  - `team_status` (for status rendering scope)
- Tool input schemas for the above no longer require explicit `repo` when fallback is configured.
- Added `LORELI_REPO` mapping to `Config.get('repo')` env layer.
- Updated docs and scaffolding comments to describe `repo` fallback usage.

## Standards Compliance Summary

- Persisted config keys introduced: `repo` (loreli.yml top-level key)
- Persisted config keys removed: none
- Config precedence/default contract changes:
  - `repo` now resolves with standard precedence (overrides > file > env > defaults)
  - New env mapping: `repo` -> `LORELI_REPO`

## Modernization Check

- No new `&&` property-access chains introduced.
- No intentional `||` defaults introduced where `??` is required.
