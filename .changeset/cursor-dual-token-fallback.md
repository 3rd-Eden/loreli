---
"loreli": patch
---

fix: keep cursor token propagation via interpolation and envFile fallback

## Summary

- Cursor scaffolding now writes both:
  - `env.GITHUB_TOKEN = "${env:GITHUB_TOKEN}"` interpolation, and
  - `envFile = ".git/loreli.env"` fallback.
- Updated both descriptor paths:
  - `CursorBackend.scaffold()` in `loreli/agent`
  - legacy descriptor generation in `loreli/workspace`
- Updated regression tests to assert both fallback paths are present and that literal tokens are never written.
- Updated workspace docs and MCP hydration comments to reflect the dual-fallback behavior.

## Standards Compliance Summary

- Persisted config keys introduced: none
- Persisted config keys removed: none
- Config precedence/default contract changes: none

## Modernization Check

- No new `&&` property-access chains introduced.
- No intentional `||` defaults introduced where `??` is required.
