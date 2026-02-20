# Loreli Gap Analysis — Reference Repos vs. Plan

Comparison of Loreli's plan against prior art in the multi-agent MCP space. Only **genuine gaps** — features, patterns, or operational concerns not already covered by the Loreli plan — are listed.

---

## 1. Backend Entry Points for Extensibility

**Source:** Prior art  
**File:** `src/claude_teams/backends/registry.py` lines 66–86  

**What it does:** Third-party backends register via Python entry point `claude_teams.backends`. Any package can add a backend without modifying core code.

**Why it matters:** Loreli uses a backend registry; plan does not mention plugin/entry-point extensibility. Third-party backends (e.g. internal tools) require a documented extension mechanism.

---

## 2. Backend-Level `graceful_shutdown` (Not Exposed as MCP Tool)

**Source:** Prior art  
**File:** `src/claude_teams/backends/base.py` lines 218–227, 480–489  

**What it does:** `Backend.graceful_shutdown(handle, timeout_s)` sends Ctrl+C to the pane and waits for idle. Protocol method; not exposed as an MCP tool.

**Why it matters:** Loreli covers the inbox-based shutdown protocol. The backend method is a different path: before escalating to `force_kill`, the server could try `graceful_shutdown` (interrupt + wait) instead of going straight to kill. Useful for escalation tiers.

---

## 3. Base Directory / Config Override for Testing

**Source:** Prior art  
**Files:** `teams.py`, `tasks.py`, `messaging.py` — all core functions accept `base_dir: Path | None`  

**What it does:** Overrides default data location (`~/.claude`). Used for tests and isolated runs.

**Why it matters:** Loreli uses GitHub; local data may be minimal. A config override pattern for tests and alternative storage is still useful for integration tests and non-default environments.

---

## 4. Atomic Config Write

**Source:** Prior art  
**File:** `src/claude_teams/teams.py` lines 146–163  

**What it does:** `write_config` uses `tempfile.mkstemp()` + `os.replace()` to avoid partial reads from concurrent agents.

**Why it matters:** Loreli uses GitHub; concurrent writes need careful handling. The same pattern applies to any shared state that can be written concurrently (e.g. cached metadata).

---

## 5. Environment-Based Backend Restriction

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 59–68, 233–241  

**What it does:** `CLAUDE_TEAMS_BACKENDS` restricts which backends are enabled. Comma-separated list; empty defaults to auto-detect.

**Why it matters:** Operational control: limit which agent types can be spawned (e.g. security, cost, compliance).

---

## 6. Dangerous Skip-Permissions Flag

**Source:** Prior art  
**File:** `src/claude_teams/spawner.py` lines 84–86, 108–109  

**What it does:** `CLAUDE_TEAMS_DANGEROUSLY_SKIP_PERMISSIONS` skips permission prompts in spawned agents. Passed as `--dangerously-skip-permissions` to Claude CLI.

**Why it matters:** Security/ops: explicitly opt-in, clearly named for risk. Documented for automation and debugging.

---

## 7. Tmux Windows vs Panes

**Source:** Prior art  
**File:** `src/claude_teams/spawner.py` lines 38–56, 269–275  

**What it does:** `USE_TMUX_WINDOWS` spawns teammates in tmux windows instead of panes. `kill_tmux_pane` checks `pane_id.startswith("@")` and uses `kill-window` vs `kill-pane`.

**Why it matters:** UX: one window per agent vs split panes. Different layouts for different workflows.

---

## 8. Tmux Target Resolution (Pane vs Window ID)

**Source:** Prior art  
**File:** `src/claude_teams/tmux_introspection.py` lines 13–49  

**What it does:** `resolve_pane_target(tmux_target)` resolves `%pane_id` vs `@window_id`. For `@window`, finds active pane via `tmux list-panes`.

**Why it matters:** If Loreli supports both pane and window IDs (e.g. `USE_TMUX_WINDOWS`), health/capture/kill must target the correct pane.

---

## 9. Composite `check_teammate` Tool

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 616–731  

**What it does:** Single call returns: `alive`, `pending_from` (messages from that teammate), `their_unread_count`, optional `output`, `error`, `push_available`, `notification_scheduled`.

**Why it matters:** Loreli has stall detection. For lead workflows, a single “status + messages from X” call reduces round-trips and improves UX.

---

## 10. Inbox Read Filtered by Sender

**Source:** Prior art  
**File:** `src/claude_teams/messaging.py` lines 81–144  

**What it does:** `read_inbox_filtered(team_name, agent_name, sender_filter, unread_only, mark_as_read, limit)` returns only messages from a given sender.

**Why it matters:** For GitHub, “comments from agent X” is analogous. Useful for filtering and pagination.

---

## 11. Message Routing Validation

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 399–404  

**What it does:** Validates: sender ≠ recipient; teammates cannot send direct messages to each other (only to team-lead).

**Why it matters:** Loreli uses GitHub; routing rules may differ (e.g. who can comment where). Explicit validation is important for correctness.

---

## 12. OpenCode Push / Session Cleanup

**Source:** Prior art  
**Files:** `opencode_client.py`, `server.py` (force_kill, process_shutdown_approved)  

**What it does:**  
- Push: `send_prompt_async` sends messages into OpenCode session in real time.  
- Cleanup: `abort_session` + `delete_session` when force_kill or process_shutdown_approved for OpenCode backend.

**Why it matters:** If Loreli supports non-tmux backends (e.g. API-based), it needs cleanup on kill and optional push for real-time delivery.

---

## 13. Pre-Spawn MCP Verification

**Source:** Prior art  
**File:** `src/claude_teams/opencode_client.py` lines 90–97  

**What it does:** `verify_mcp_configured(server_url)` checks that `claude-teams` MCP is connected before spawning OpenCode teammate. Fails with a clear error message.

**Why it matters:** Fails fast before spawning; avoids silent failures.

---

## 14. One-Shot Output Truncation

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 36, 596–597  

**What it does:** `_ONE_SHOT_RESULT_MAX_CHARS = 12000`; truncates output with `"\n\n[truncated]"` suffix.

**Why it matters:** Prevents oversized messages from one-shot backends.

---

## 15. One-Shot Timeout and Timeout Message

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 37, 577–585  

**What it does:** `_ONE_SHOT_TIMEOUT_S = 900`; if timeout, sends `"{agent_name} timed out before producing output."` to lead inbox.

**Why it matters:** Loreli covers one-shot relay; configurable timeout and explicit timeout message are important for production.

---

## 16. One-Shot Relay Cleanup

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 598–608  

**What it does:**  
- Unlink result file after relay.  
- Kill retained pane after capturing output.

**Why it matters:** Avoids orphaned temp files and panes.

---

## 17. Spawn Rollback on Failure

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 263–265  

**What it does:** If `backend.spawn()` throws, `teams.remove_member(team_name, name)` before re-raising.

**Why it matters:** Prevents orphaned config entries when spawn fails.

---

## 18. Spawn Rollback for API-Based Backends

**Source:** Prior art  
**File:** `src/claude_teams/spawner.py` lines 249–264  

**What it does:** On exception: `abort_session`, `delete_session`, `remove_member` for OpenCode.

**Why it matters:** Full cleanup for API-based backends when spawn fails.

---

## 19. Relay Task Exception Logging

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 144–150, 297  

**What it does:** `add_done_callback(_log_relay_task_exception)` on one-shot relay task; logs unhandled exceptions.

**Why it matters:** Avoids silent failures in background relay tasks.

---

## 20. Non-Fatal `remain-on-exit` Failure

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 283–286  

**What it does:** `try/except` around `retain_pane_after_exit`; logs and continues if it fails.

**Why it matters:** Relay can still work via pane capture; failure is non-fatal.

---

## 21. `process_shutdown_approved` Must Kill Pane

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 599–614  

**What it does:** One approach kills the tmux pane (and OpenCode session) in `process_shutdown_approved`. An alternative only removes the member and resets tasks.

**Why it matters:** After approving shutdown, an agent may not exit quickly. Lead must kill the pane to avoid orphaned processes.

---

## 22. `kill` Handles Window vs Pane

**Source:** Prior art  
**File:** `src/claude_teams/spawner.py` lines 269–275  

**What it does:** If `pane_id.startswith("@")`, use `kill-window`; else `kill-pane`.

**Why it matters:** Required when using `USE_TMUX_WINDOWS`.

---

## 23. Lead Model Configuration

**Source:** Prior art  
**File:** `src/claude_teams/teams.py` lines 49–50  

**What it does:** `create_team(..., lead_model: str = "claude-opus-4-6")` — configurable model for lead.

**Why it matters:** Loreli may not have a “lead” agent in the same sense; if it does, model selection should be configurable.

---

## 24. Stress Test / Lifecycle Script

**Source:** Prior art  
**File:** `stress_test_lifecycle.py`  

**What it does:** Standalone script exercising edge cases (empty name, special chars, duplicates, double delete, etc.) outside pytest.

**Why it matters:** Extra validation and regression coverage for lifecycle and edge cases.

---

## 25. CLI Beyond Serve

**Source:** Prior art  
**File:** `src/claude_teams/cli.py`  

**What it does:** Commands: `serve`, `backends`, `config`, `status`, `inbox`, `health`, `kill`. All support `--json` for scriptability.

**Why it matters:** For GitHub-based Loreli, CLI equivalents may be different (e.g. `status` via GitHub API), but operational tooling for humans and scripts is important.

---

## 26. SIGINT Handling

**Source:** Prior art  
**Files:** `server.py` main, `cli.py` serve  

**What it does:** `signal.signal(signal.SIGINT, lambda *_: os._exit(0))` — immediate exit, skips Python cleanup.

**Why it matters:** Avoids atexit/signal handlers that can hang during shutdown.

---

## 27. Logging Configuration

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 857–859  

**What it does:** `logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")` in `main()`.

**Why it matters:** Without explicit configuration, the default log format is used. Explicit logging improves debugging and observability.

---

## 28. Backend Interactivity Methods (Not Exposed as Tools)

**Source:** Prior art  
**File:** `src/claude_teams/backends/base.py`  

**What it does:** `Backend` protocol includes `send`, `wait_idle`, `execute_in_pane` — send keys into pane, wait for idle, run shell commands.

**Why it matters:** For debugging or advanced use; Loreli does not need these as MCP tools, but they may be useful for internal tooling or debugging.

---

## 29. `poll_inbox` Long-Poll

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 451–472  

**What it does:** `poll_inbox(team_name, agent_name, timeout_ms=30000)` — polls until messages or timeout.

**Why it matters:** Loreli uses GitHub; webhooks may replace polling. For clients without webhooks, long-polling is still useful.

---

## 30. `IdleNotification` Message Type

**Source:** Prior art  
**File:** `src/claude_teams/models.py` (lines 136–142)  

**What it does:** Structured message type for agents to signal “idle/available”.

**Why it matters:** Loreli uses stall detection; an explicit “idle” signal can complement that.

---

## Summary Table

| # | Gap | Location | Priority |
|---|-----|----------|----------|
| 1 | Backend entry points | registry.py | Medium |
| 2 | Backend.graceful_shutdown before force_kill | base.py | Low |
| 3 | base_dir override for testing | teams, tasks, messaging | Medium |
| 4 | Atomic config write | teams.py | High |
| 5 | CLAUDE_TEAMS_BACKENDS env | server.py | Medium |
| 6 | DANGEROUSLY_SKIP_PERMISSIONS | spawner.py | Low |
| 7 | USE_TMUX_WINDOWS | spawner.py | Low |
| 8 | Pane vs window target resolution | tmux_introspection.py | Medium |
| 9 | Composite check_teammate tool | server.py | Medium |
| 10 | read_inbox_filtered (sender) | messaging.py | Low |
| 11 | Message routing validation | server.py | Medium |
| 12 | API backend cleanup on kill | opencode_client, server | High |
| 13 | Pre-spawn MCP verification | opencode_client.py | Medium |
| 14 | One-shot result truncation | server.py | Medium |
| 15 | One-shot timeout + message | server.py | Medium |
| 16 | One-shot relay cleanup | server.py | High |
| 17 | Spawn rollback on failure | server.py | High |
| 18 | API spawn rollback | spawner.py | High |
| 19 | Relay task exception logging | server.py | Medium |
| 20 | Non-fatal remain-on-exit | server.py | Low |
| 21 | process_shutdown_approved kills pane | server.py | High |
| 22 | kill handles window vs pane | spawner.py | Medium |
| 23 | Lead model config | teams.py | Low |
| 24 | Stress test script | stress_test_lifecycle.py | Low |
| 25 | CLI beyond serve | cli.py | Medium |
| 26 | SIGINT handling | server, cli | Medium |
| 27 | Logging config | server.py | Low |
| 28 | Backend send/wait_idle/execute_in_pane | base.py | Low |
| 29 | poll_inbox long-poll | server.py | Low |
| 30 | IdleNotification type | models.py | Low |
