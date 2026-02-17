---
"loreli": minor
---

feat: themed system comments and marker-based parsing

## Summary

Adds a new `loreli/marker` package that provides machine-readable HTML comment
markers for GitHub content, replacing all previous text-based body parsing.

### New: `loreli/marker` package
- `mark(type, data?)` — emit a `<!-- loreli:TYPE key="value" -->` marker
- `has(body, type)` — check if a body contains a marker type
- `parse(body, type)` — extract key-value data from a marker
- `strip(body, type)` — remove a marker and everything after it

### Migrations
- **Review events**: `hub/github.js` now uses `mark('review-event', { event })` and
  `parse()` for self-review detection (legacy `=` format removed)
- **Agent filter**: `gate.js` uses `has(body, 'agent')` instead of scanning for
  `| Agent | {name} |` in the signature table
- **Signature strip**: `Identity.strip()` uses `has(body, 'signature')` + `strip()`
  exclusively (legacy `***` + table-header heuristic removed)
- **Claim detection**: `action.claimant()` uses `has(body, 'claim')` + `parse()`
  exclusively (legacy `'Claimed by'` text fallback removed)

### Themed Identity methods
- `Identity.claim()` — themed claim messages from faction data
- `Identity.approval()` — themed approval messages
- `Identity.release()` — themed release messages for terminated agents
- `Identity.gate(mentions)` — themed HITL messages

### Theme data expansion
- All 9 themes now include `claims`, `approvals`, `releases`, and `gates` arrays
  (10 messages each, per faction)
- Config validation and scaffold updated to accept all 9 themes

### Wiring
- Action `claim()` emits `loreli:claim` marker + themed text
- Review `signoff()` emits `loreli:signoff` marker + themed text
- Review `gate()` emits `loreli:gate` marker + themed text
- Action `reassign()` emits `loreli:release` marker + themed text
- Hub `_stamp()` injects `loreli:agent` marker before signature
- Identity `signature()` emits `loreli:signature` marker
- MCP `comment` tool supports `claim: true` flag
- Agent listing includes Theme column

### Modernization check
- No new `&&` property-access chains introduced
- `?.` and `??` used consistently in all touched code
- No `||` defaults used where `??` is more correct
