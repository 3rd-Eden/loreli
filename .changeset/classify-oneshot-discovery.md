---
"loreli": minor
---

feat: add `loreli/classify`, backend oneshot calls, and runtime model discovery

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
