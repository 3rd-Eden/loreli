---
"loreli": minor
---

feat: add repo fallback config for standalone MCP and CLI tool usage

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
