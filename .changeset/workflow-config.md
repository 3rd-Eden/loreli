---
"loreli": major
---

Consolidate all per-role configuration into `workflows.{role}` section.

Breaking: `scaling.maxPerRole`, `prompts`, `review`, and `trace.workflows` config keys are removed.
Each role (action, reviewer, risk, planner) now has a unified block under `workflows` with
`model`, `maxAgents`, `prompt`, `trace`, and `skip` (risk only).

Per-role model selection is now supported — each workflow can use a different model tier
(fast, balanced, powerful) instead of everything defaulting to the global `model`.
