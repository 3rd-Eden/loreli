---
"loreli": major
---

feat: HITL improvements, risk agent, and human-readable durations

## Breaking Changes

- **`merge.gate` removed**: The old `merge.gate` config key is removed. Use `merge.hitl` (boolean) instead.
- **`awaiting_human` → `awaiting_hitl`**: Agent session state renamed. Stored session files with the old state name will not be recognized.
- **`gatedAt` → `hitlAt`**: Session and API return values use the new property name.
- **`maxRounds` default bumped from 3 to 7**: Review and planner workflows allow more revision rounds before escalation.

## New Features

### Risk Assessment Package (`loreli/risk`)
- New standalone `packages/risk/` workflow on equal footing with planner/action/review
- New `risk` agent role with dedicated `RiskWorkflow` extending `Workflow`
- Reactor handlers: `assess`, `verdict`, `risk-reap` — registered before review handlers
- LLM-driven evaluation of proportionality, destructiveness, infrastructure impact, reversibility, and scope creep
- CRITICAL verdict → immediate HITL escalation (no reviewer dispatched)
- MEDIUM verdict → reviewer dispatched with risk context in prompt
- LOW verdict → normal reviewer dispatch
- Contract with review is GitHub labels (`loreli:low-risk`, `loreli:medium-risk`, `loreli:critical-risk`)
- ReviewWorkflow.scan() uses label gate — only dispatches reviewer for risk-labeled PRs
- Receives original planning objective, linked issue body, file stats, and unified diff

### HITL Timeout (`hitl.timeout`)
- New `hitl.timeout` config (default: 3 days) for stale HITL detection
- `reap()` handlers on both ReviewWorkflow and PlannerWorkflow scan for stale items
- Past timeout: applies `loreli:stale` label and re-pings configured reviewers
- Set to `null` to disable timeout

### Safety Net Improvements
- Planner safety net escalates to HITL instead of auto-approving
- Review escalation without human reviewers posts HITL comment + labels instead of auto-approving
- Merge failure posts HITL comment with error context + `loreli:merge-failed` label

### Human-Readable Durations
- Duration config values in `loreli.yml` accept human-readable strings via `ms` package (`'10m'`, `'3d'`, `'2s'`)
- Raw millisecond numbers remain supported as an input format
- Defaults use `ms()` at module load time for readable source code

### Rename: Human Gate → Human In The Loop (HITL)
- All code, docs, prompts, themes, and PDRs updated
- MCP tool renamed from `gate` to `hitl`
- Theme messages updated from "human gate" to "HITL"

## Modernization Check
- No new `&&` property-access chains introduced
- `?.` and `??` used consistently in all touched code
- No `||` defaults used where `??` is more correct
