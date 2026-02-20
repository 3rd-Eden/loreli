# Remove One-Shot, Sampling, and MCP Backend Architecture

## Design Decision

Loreli's orchestration model is fundamentally interactive: agents are assigned to issues, work on code, receive review feedback, iterate across multiple turns, and manage their own commits/PRs/comments via MCP tools. All three supported CLIs have identical mode support:

| Mode | Claude Code | Codex CLI | Cursor Agent |
|------|-------------|-----------|--------------|
| Interactive | `claude` | `codex` | `cursor-agent` |
| One-shot | `claude -p` | `codex exec` | `cursor-agent -p` |
| Resume | `claude -r` | `codex resume` | `--resume` |

One-shot was a workaround, not a requirement. The relay infrastructure (~300 lines across action/review) exists solely to compensate for one-shot agents being unable to use MCP tools after exit. The sampling backend was a zero-dependency fallback that delegates work to the connected IDE — but Loreli always has CLI backends available. The codex-mcp backend (Codex-as-MCP-server) is superseded by interactive CLI mode. The copilot backend is an unimplemented placeholder.

**After this change:**
- Three CLI backends: `claude`, `codex`, `cursor` — all interactive, all tmux-based
- No `oneshot` property, no `type` field in registry metadata
- No `SamplingBackend`, `CodexMcpBackend`, or `CopilotBackend`
- No action relay, review relay-forward, or `orchestrator.sample()`

---

## Phase 1: Spike Codex Interactive Readiness

Before rewriting the backend, determine what Codex's interactive TUI renders that can serve as a readiness signal for `_navigate()`.

- Launch `codex --no-alt-screen --full-auto -C /tmp/test-repo` in a tmux pane
- Capture pane output at various stages of startup
- Identify: banner text, prompt indicator, MCP connection signal
- Compare with Claude's `"Claude Code"` banner and Cursor's `"Cursor Agent v"` banner

This spike determines the `_navigate()` implementation before touching production code.

---

## Phase 2: Rewrite CodexBackend as Interactive

**File:** `packages/agent/src/backends/codex.js`

Replace one-shot architecture with Claude/Cursor-style interactive backend:

- **`buildCommand()`** — Change from `codex exec --model ... --full-auto --skip-git-repo-check` to:
  ```
  codex --model ${model} --full-auto --no-alt-screen -C '${cwd}' ${mcpFlags} ${rulesFlags}
  ```
  - `--no-alt-screen` is critical — without it the TUI uses the alternate screen buffer and `tmux capture-pane` returns empty output
  - Drop `--skip-git-repo-check` — workspaces are git repos after clone
  - Drop `exec` subcommand

- **Constructor** — Remove `oneshot: true` (property is deleted entirely in Phase 3)

- **`spawn()`** — Standard interactive pattern:
  ```js
  async spawn() {
    const cmd = this._shell(`exec ${this.command}`, this._env);
    this.paneId = await this._launch(cmd);
    this.transition('spawned');
    await this._navigate();
  }
  ```

- **`_navigate()`** — New readiness detection method (signal determined by Phase 1 spike)

- **`send()`** — File-based send matching Claude/Cursor:
  ```js
  async send(message) {
    if (!this.paneId) throw new Error('Agent not spawned');
    if (this.canTransition('working')) this.transition('working');
    if (!message.includes('\n')) {
      await this.tmux.send(this.paneId, message);
      return;
    }
    // write to .loreli/task-{ts}.md, send reference via tmux
  }
  ```

- **Delete:** `_dispatched`, launcher script writing, stdin piping, pane kill/respawn in `send()`

---

## Phase 3: Remove `oneshot` and `type` from Agent Layer

### `packages/agent/src/cli.js`

- Delete `this.oneshot = opts.oneshot ?? false` and its `@param`
- Delete the `if (this.oneshot)` branch in `spawn()` — else path becomes the only path
- Remove "dormant via relay()" in `stop()` JSDoc

### `packages/agent/src/backends/index.js`

- Remove `type` from `BUILTIN_BACKENDS` entries and all Map value shapes
- Remove `type` from `discover()` set calls and `register()` calls
- Delete `isInteractive()` method
- Delete `preferInteractive()` method
- Remove sampling auto-registration block in `discover()`
- Remove `'sampling'` from `defaultBackend()` fallback
- Update all JSDoc type annotations to remove `type` field

### Delete backend files

- Delete `packages/agent/src/backends/sampling.js`
- Delete `packages/agent/src/backends/codex-mcp.js`
- Delete `packages/agent/src/backends/copilot.js`
- Remove their entries from `BUILTIN_BACKENDS` in `index.js`
- Remove their exports from `packages/agent/src/index.js`

### `packages/agent/src/factory.js`

- Remove `if (opts.server)` branch that forces `backendName = 'sampling'`
- Remove `if (opts.server) agentOpts.server = opts.server` line
- Remove `@param {object} [opts.server]` from JSDoc
- Remove sampling skip comment in worktree creation block (`!opts.server`)
- Simplify: `backendName = this.backends.forProvider(provider)` is now the only path

---

## Phase 4: Remove Action Relay Pipeline

**File:** `packages/action/src/index.js`

- Delete `ONE_SHOT_TIMEOUT` constant
- Delete `relay()` method (poll-until-exit, capture, strip-ANSI, truncate, post-comment, auto-commit, create-PR)
- Delete `_relaying` set if present
- Remove `if (agent.oneshot)` branches in `dispatch()` and `work()` that called `relay()`

---

## Phase 5: Remove Review Relay Forward

**File:** `packages/review/src/index.js`

- Delete `_relayForward()` method
- In `forward()`: remove `if (agent.oneshot)` branch that started `_relayForward`
- In `forward()`: simplify dedup — `if (agent && !agent.oneshot && latest.commitId)` becomes `if (agent && latest.commitId)`
- Remove dormant-respawn guard before forwarding feedback
- Update dormant eviction comments in `scan()`

---

## Phase 6: Clean Up Orchestrator

**File:** `packages/orchestrator/src/index.js`

- Delete `this._server` property and its JSDoc
- Delete `sample()` method
- Remove stall-nudge `if (!agent.oneshot)` guard — all agents can be nudged
- Remove `preferInteractive()` call in scaling — `forProvider()` is sufficient
- Remove `_server` wiring comment references
- In `enlist()`: remove `server: peer?.server` passthrough
- Update all one-shot comments

---

## Phase 7: Clean Up MCP Wiring

### `packages/mcp/src/index.js`

- Remove `samplingAvailable: false` from context
- Remove `ctx.samplingAvailable = Boolean(caps.sampling)` in oninitialized

### `packages/mcp/src/tools/start.js`

- Remove `else if (ctx.samplingAvailable) strategy = 'mcp-sampling'` — strategy is now `'error'` when no CLI backends found
- Remove `_server` wiring block: `if (ctx.orchestrator && ctx.server?.server) ctx.orchestrator._server = ctx.server.server`

### `packages/mcp/src/tools/agents.js`

- Remove `if (backendName === 'sampling') opts.server = ctx.server?.server` line and comment

---

## Phase 8: Convert Planner Blocker Detection to Heuristic

Blocker detection is important — without it the planner dispatches agents to revise plans that depend on unresolved work. The current LLM-based `classifyRefs()` is overkill for this task: blocker language follows predictable patterns ("need #N merged", "blocked by #N", "depends on #N").

### Move classifier to `packages/knowledge`

Add `classifyRefs(comments, refs)` to `packages/knowledge/src/index.js` alongside the existing `classify()` function. Both use the same keyword-heuristic pattern:

```js
const BLOCKER_SIGNALS = [
  /\bneed(?:s|ed)?\s+#\d+/i,
  /\bblock(?:s|ed|ing)?\s+(?:by\s+)?#\d+/i,
  /\bdepend(?:s|ing)?\s+on\s+#\d+/i,
  /\bwait(?:s|ing)?\s+(?:for|on)\s+#\d+/i,
  /\brequir(?:es?|ing)\s+#\d+/i,
  /\bprerequisite\b.*#\d+/i,
  /\bafter\s+#\d+\s+(?:is\s+)?(?:resolved|merged|closed)/i,
  /\bbefore\s+(?:we|this)\s+can\b.*#\d+/i,
  /\bcan(?:no|')?t\s+(?:proceed|start|continue)\b.*#\d+/i
];
```

For each ref `#N`, scan comments containing that ref for blocker signals. If any match, classify as blocker; otherwise informational.

### Update planner

**File:** `packages/planner/src/index.js`

- Replace `import` of `classifyRefs` prompt/template with `import { classifyRefs } from 'loreli/knowledge'`
- Remove `sampleFn` binding: `const sampleFn = this.orchestrator.sample?.bind(...)` — no longer needed
- Change call from `classifyRefs(comments, refs, sampleFn)` to `classifyRefs(comments, refs)` — now synchronous/heuristic
- Delete `CLASSIFY_REFS_TEMPLATE` constant
- Delete `packages/planner/prompts/classify-refs.md` prompt file
- Delete the old `classifyRefs()` and `extractRefs()` functions from the planner (moved to knowledge)
- Update comments — reframe commitment locks as focus/quality, not one-shot constraints
- Keep one-per-tick dispatch and commitment lock logic (good practice regardless)

---

## Phase 9: Tests

### Delete/remove

- **`packages/agent/test/index.test.js`**: Remove `SamplingBackend` describe block, all `oneshot` assertions, `'is oneshot'` tests, `'spawn sets remain-on-exit for oneshot backends'`
- **`packages/agent/test/scaffold.test.js`**: Change all `type: 'one-shot'` to remove `type` field
- **`packages/action/test/index.test.js`**: Delete `#work (one-shot relay)` describe block and all relay tests
- **`packages/review/test/index.test.js`**: Delete `_relayForward` tests, dormant respawn tests, oneshot dedup tests
- **`packages/orchestrator/test/index.test.js`**: Delete `tier 1: skips nudge for one-shot agents`
- **`packages/orchestrator/test/scale.test.js`**: Remove `type` from all fixture registrations
- **`packages/orchestrator/test/rapid-death.test.js`**: Remove `type` from all fixture registrations
- **`packages/planner/test/index.test.js`**: Update `classifyRefs` tests to use heuristic version from `loreli/knowledge`, remove sampling references
- **`packages/tmux/test/index.test.js`**: Keep remain-on-exit tests (useful independent of one-shot concept)

### Add

- Test that CodexBackend no longer has an `oneshot` property
- Test `buildCommand()` produces `codex --model ... --full-auto --no-alt-screen` (no `exec`)
- Test `send()` uses file-based pattern for multi-line messages
- Test `_navigate()` readiness detection
- Test heuristic `classifyRefs()` in `packages/knowledge/test/` — blocker signal detection, informational fallback, multi-ref classification

---

## Phase 10: Documentation

- **`packages/agent/README.md`**: Remove one-shot column, sampling section, codex-mcp section, copilot section. Update Codex as interactive. Update architecture diagram.
- **`packages/action/README.md`**: Remove one-shot relay section
- **`packages/mcp/README.md`**: Delete "One-Shot Relay" section, remove sampling references
- **`packages/mcp/instructions.md`**: Update Codex from "one-shot" to "interactive", remove "MCP Sampling (fallback)"
- **`packages/orchestrator/README.md`**: Remove preferInteractive reference
- **`packages/planner/README.md`**: Remove sampling fallback documentation
- **`README.md`**: Update backend table (3 backends, all interactive), update mermaid diagram
- **`GAP_ANALYSIS.md`**: Mark items 14-16 (one-shot truncation/timeout/relay) as removed
- **`docs/pdr/`**: Update PDR-002 and PDR-011 one-shot relay references

---

## Risk

**Codex TUI readiness detection** is the only unknown. Phase 1 spike must identify the banner/prompt signal before implementation. Fallback options if `--no-alt-screen` TUI has no capturable signal:
1. Timeout-based approach
2. `tmux display-message` foreground command check
3. `.loreli/mcp-ready` marker file (already written by MCP server `oninitialized` callback)

**Blocker classification accuracy** — The heuristic `classifyRefs()` replacement covers common blocker language patterns but may miss subtle or novel phrasing that an LLM would catch. The graceful degradation is safe (missed blockers become informational — agents attempt work, reviewers or the next tick catch the dependency), and heuristic patterns can be expanded over time based on observed misses.
