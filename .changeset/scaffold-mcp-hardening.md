---
"loreli": patch
---

fix: harden scaffolded MCP client config and startup preflight behavior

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
