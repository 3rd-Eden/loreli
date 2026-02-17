---
"loreli": minor
---

feat: event-driven agent lifecycle and E2E-validated MVP

## Summary

Replaces fragile polling-based `reap()` methods with event-driven agent
termination in `promote()` and `land()`, completing the autonomous
workflow loop. The full system — planning, review, promotion, action,
PR review, merge, and cleanup — passes 28/28 E2E acceptance tests
against real AI agents and real GitHub.

### Event-Driven Agent Lifecycle

- **PlannerWorkflow.promote()**: kills planner and reviewer agents
  immediately when all discussions are resolved; clears `_reviewing`
  and `_inflight` state.
- **ReviewWorkflow.land()**: kills the reviewer agent when a PR is
  finalized; kills action agents when the last PR merges and no open
  loreli issues remain.
- **Deleted**: `PlannerWorkflow.reap()`, `ReviewWorkflow.reap()`,
  `ActionWorkflow.reap()` — replaced by the event-driven handlers.
- **Bootstrap**: removed role-specific `planner-reap`, `review-reap`,
  `action-reap` reactor registrations; kept global `orchestrator.reap()`
  as a dormant-only safety net.

### Test Infrastructure

- **Configurable `readyTimeout`**: Claude and Cursor backends accept
  `opts.readyTimeout` to bypass the 60s agent readiness poll in tests.
  `test-utils/createAgent()` defaults to `readyTimeout: 0`.
- **`resetTestSession()` robustness**: handles both `"duplicate session"`
  and `"already exists"` tmux errors.
- **E2E monitor**: `e2e/monitor.js` provides event-driven observation
  of running E2E tests via `fs.watch` on loreli log and terminal output.

### Planner Enhancements

- **Commitment lock**: `review()` locks a reviewer to a single discussion
  until resolved, preventing ping-pong dispatch.
- **Plan review prompts**: dedicated `plan-reviewer.md` and
  `tiebreaker-reviewer.md` for adversarial plan assessment.

### Modernization check

- No new `&&` property-access chains introduced
- `?.` and `??` used consistently in all touched code
- `orchestrator.kill()` used instead of `shutdown()` for immediate
  termination (no 60s timeout for completed agents)
