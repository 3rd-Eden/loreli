# Changelog

## 2.0.0

### Major Changes

- a7cf09f: feat: add HITL-first risk review, feedback learning, and new session state names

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

- b254698: Consolidate all per-role configuration into `workflows.{role}` section.

  Breaking: `scaling.maxPerRole`, `prompts`, `review`, and `trace.workflows` config keys are removed.
  Each role (action, reviewer, risk, planner) now has a unified block under `workflows` with
  `model`, `maxAgents`, `prompt`, `trace`, and `skip` (risk only).

  Per-role model selection is now supported — each workflow can use a different model tier
  (fast, balanced, powerful) instead of everything defaulting to the global `model`.

### Minor Changes

- a7cf09f: feat: add `loreli/classify`, backend oneshot calls, and runtime model discovery

  ## Summary

  - Add the new `loreli/classify` package for prompt-driven LLM classification with built-in `pane-state`, `feedback`, and `blocker` templates.
  - Add static `oneshot(prompt, opts)` helpers to CLI backends plus `BackendRegistry.oneshot()` for non-interactive calls without tmux session management.
  - Add runtime model discovery:
    - `cursor-agent --list-models` parsing and tier classification
    - proxy-backed `/v1/models` and `/models` discovery for Claude and Codex when base URLs are configured
  - Extend model resolution to use config override -> discovery -> static defaults -> pass-through.
  - Add `classify.*` config keys and `timeouts.proxyDiscovery` so classifier and discovery behavior can be tuned without code changes.

  ## Standards Compliance Summary

  - Persisted config keys introduced:
    - `classify.model`
    - `classify.maxLines`
    - `classify.timeout`
    - `classify.maxRetries`
    - `timeouts.proxyDiscovery`
  - Persisted config keys removed: none
  - Config precedence/default contract changes:
    - model alias resolution now prefers runtime discovery over static defaults when discovery data exists

  ## Modernization Check

  - No new `&&` property-access chains introduced.
  - No intentional `||` defaults introduced where `??` is required.

- a7cf09f: feat: add the `refactor` MCP tool for opportunistic bug and tech-debt intake

  ## Summary

  - Add a new agent-only `refactor` MCP tool for reporting bugs, code smells, refactors, and tech debt discovered during implementation.
  - Validate `kind`, `impact`, and optional file hints at the tool boundary.
  - Deduplicate against existing issues and `loreli:refactor` discussions before creating new work.
  - Route accepted reports into the normal Loreli planning pipeline as labeled discussions.
  - Document the tool in the MCP package README and include it in the exported server tool list.

  ## Standards Compliance Summary

  - Persisted config keys introduced: none
  - Persisted config keys removed: none
  - Config precedence/default contract changes: none

  ## Modernization Check

  - No new `&&` property-access chains introduced.
  - No intentional `||` defaults introduced where `??` is required.

- a7cf09f: feat: add repo fallback config for standalone MCP and CLI tool usage

  ## Summary

  - Add top-level `repo` config support for `owner/name` repository fallback resolution.
  - Add `Config.loadLocal(path?)` so local `loreli.yml` can seed repo-scoped tools before `start` hydrates a session.
  - Update repo-scoped MCP tools to use explicit `repo` when provided, then fall back to configured `repo`.
  - Add `LORELI_REPO` environment mapping and scaffold/document the new fallback behavior.
  - Make `start` accept repo fallback instead of requiring `--repo` on every invocation.

  ## Standards Compliance Summary

  - Persisted config keys introduced:
    - `repo`
  - Persisted config keys removed: none
  - Config precedence/default contract changes:
    - `repo` now resolves through overrides -> `loreli.yml` -> `LORELI_REPO` -> defaults

  ## Modernization Check

  - No new `&&` property-access chains introduced.
  - No intentional `||` defaults introduced where `??` is required.

### Patch Changes

- a7cf09f: fix: harden scaffolded MCP client config and startup preflight behavior

  ## Summary

  - Ensure scaffolded and repaired Codex MCP configs keep `env_vars = ["GITHUB_TOKEN"]` in the correct `[mcp_servers.loreli]` table.
  - Keep Cursor token forwarding on both interpolation and `envFile` fallback paths without writing literal secrets into config.
  - Add tmux preflight validation to MCP startup so missing tmux is surfaced immediately.
  - Repair existing workspace MCP configs during `start` instead of only fixing newly scaffolded files.

  ## Standards Compliance Summary

  - Persisted config keys introduced: none
  - Persisted config keys removed: none
  - Config precedence/default contract changes: none

  ## Modernization Check

  - No new `&&` property-access chains introduced.
  - No intentional `||` defaults introduced where `??` is required.

All notable changes to this project will be documented in this file.

## Unreleased

- No public releases yet.
- `package.json` remains at version `0.0.0` to prevent accidental publishes.
- Pending changes are tracked in `.changeset/` entries.
