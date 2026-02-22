---
"loreli": patch
---

fix: restore codex env_vars token forwarding in scaffolded MCP configs

## Summary

- `packages/workspace` now includes `env_vars = ["GITHUB_TOKEN"]` in the default `CODEX_TOML` scaffold.
- `codexToml(context)` now keeps `env_vars` in the parent `[mcp_servers.loreli]` table (before `[mcp_servers.loreli.env]`), avoiding scope mistakes that break forwarding.
- `start` now repairs existing `.codex/config.toml` files that already contain the loreli MCP section but are missing or misplacing `env_vars`.
- Static scaffolding template `packages/mcp/scaffolding/mcp-configs/.codex/config.toml` now includes `env_vars` by default.
- Added targeted regression tests and TTD comments documenting why this behavior is required.

## Standards Compliance Summary

- Persisted config keys introduced: none
- Persisted config keys removed: none
- Config precedence/default contract changes: none

## Modernization Check

- No new `&&` property-access chains introduced.
- No new `||` defaults introduced where `??` is required.
