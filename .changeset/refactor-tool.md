---
"loreli": minor
---

feat: add the `refactor` MCP tool for opportunistic bug and tech-debt intake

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
