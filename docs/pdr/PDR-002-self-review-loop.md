# PDR-002: Self-Review Loop

| Field | Value |
|-------|-------|
| **Priority** | P0 |
| **Status** | Implemented (2026-02-22) |
| **Effort** | M |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Redefining the role of the engineer" |

## Implementation Status

PDR-002 is implemented via the `pr/create` quality gates in `packages/mcp/src/tools/github.js`, plus matching config/schema/docs/tests.

- **R1: Pre-PR validation gate** — Implemented. `pr.validation.command` runs before PR creation and blocks on non-zero exit.
- **R2: Configurable validation command** — Implemented. Validation is configured through `loreli.yml` at `pr.validation.command`.
- **R3: Self-review prompt injection** — Implemented (optional). `pr.selfReview.enabled` forces a two-step flow; first `pr/create` returns preview, second requires `confirm: true`.
- **R4: Iteration loop** — Implemented. Failed validation and missing/stale self-review confirmation return actionable errors and allow immediate retry.
- **R5: Validation output in error messages** — Implemented. Validation failures return captured command output (stdout/stderr, clipped for MCP response safety).
- **R6: No blocking on unconfigured repos** — Superseded by quality-first defaults. The shipped contract now defaults to `pr.validation.command: "npm test"` and `pr.selfReview.enabled: true`; repositories can explicitly opt out.
- **R7: Relay path compatibility** — Implemented by architecture. PR creation is centralized in `pr/create`; there is no separate relay auto-PR path that can bypass the gate.

Accepted gap:
- Self-review preview currently returns status and diff stats (not a full patch diff). This tradeoff is accepted for now.

Note:
- The proposal text below preserves historical context from draft time and references earlier key names (`validate`, `self_review`, `confirmed`). The implemented contract uses `pr.validation.command`, `pr.selfReview.enabled`, and `confirm`.

## Problem Statement

The Harness Engineering article describes a tight inner review loop where the action agent reviews its own changes locally, requests additional agent reviews, responds to feedback, and iterates until all reviewers are satisfied — before any external review begins. They call this a "Ralph Wiggum Loop." This front-loads quality and catches issues early, reducing the cost and duration of the cross-agent review cycle.

Loreli today has a strictly sequential workflow: the action agent implements work and creates a PR (`pr` tool, action `create`), then a separate reviewer agent reviews it. There is no self-review step. The `pr` tool in `packages/mcp/src/tools/github.js` validates role (must be `action`) and required args (`title`, `body`, `head`), then auto-commits, pushes, and creates the PR — with zero validation of the code itself. The action prompt (`packages/action/prompts/action.md`) instructs agents to write tests and stay in scope, but this is guidance, not enforcement.

The result: every PR that reaches the reviewer contains whatever the action agent produced on its first pass. Trivially catchable issues (failing tests, lint violations, missing imports) consume expensive cross-agent review cycles. Each review round involves dispatching the reviewer, waiting for its analysis, forwarding feedback to the action agent, and re-dispatching the reviewer — a multi-minute cycle that could be avoided with a local self-check.

## Current State

### PR creation flow (`packages/mcp/src/tools/github.js`, lines 326-369)

1. Agent calls `pr` tool with `action: "create"`, `title`, `body`, `head`
2. Tool validates: role must be `action`, all three args required
3. `commitAndPush(cwd, args.title)` — stages, commits, pushes all workspace changes
4. `scoped.propose()` — creates the PR on GitHub with labels and `Closes #N` reference
5. No test execution, no lint check, no diff review, no self-assessment

### Action dispatch flow (`packages/action/src/index.js`)

- `work()` and `_dispatch()` claim issues, render prompts, and send to agents
- `relay()` handles agent completion: waits for exit, auto-commits, creates PR
- Neither path runs any validation before the PR is created

### Review flow (`packages/review/src/index.js`)

- `scan()` detects new PRs and dispatches opposing-provider reviewers
- `forward()` relays `REQUEST_CHANGES` feedback to the action agent
- `land()` detects `APPROVED` reviews and merges or gates
- Round tracking (`maxRounds`) caps the review cycle and escalates

### Cost of the current flow

Each review round requires:
1. Reviewer dispatch (render prompt, send to agent)
2. Reviewer analysis (reads diff, writes review — tokens + time)
3. Forward relay (orchestrator detects review, renders action prompt)
4. Action agent rework (reads feedback, modifies code — tokens + time)
5. Agent completion (commit, push)
6. Reviewer re-dispatch (render prompt again, send to reviewer)

For issues that would be caught by running `npm test`, this entire cycle is waste.

## Requirements

1. **R1: Pre-PR validation gate** — Before the `pr` tool creates a pull request, it must execute a configurable validation command in the agent's workspace. If validation fails, the tool must return the failure output to the agent instead of creating the PR.

2. **R2: Configurable validation command** — The validation command must be configurable in `loreli.yml` (e.g. `validate: "npm test"`, `validate: "pnpm lint && pnpm test"`). When not configured, the gate is skipped and behavior is identical to today.

3. **R3: Self-review prompt injection** — After validation passes but before PR creation, the `pr` tool should present the agent's own diff back to it with a self-review prompt. The agent must explicitly confirm or iterate before the PR is created. This can be an optional mode controlled by config.

4. **R4: Iteration loop** — When validation fails or self-review identifies issues, the agent must be able to make changes and retry `pr create` without manual intervention. The tool should return actionable error output, not just "validation failed."

5. **R5: Validation output in error messages** — Validation failures must return the full command output (stdout + stderr, truncated to a reasonable limit) so the agent has the context to fix the issue without guessing.

6. **R6: No blocking on unconfigured repos** — Repositories without a `validate` key in `loreli.yml` must continue to work exactly as today. The self-review gate is opt-in.

7. **R7: Relay path compatibility** — The relay path in `packages/action/src/index.js` (which auto-commits when agents complete) must also respect the validation gate. If validation fails during relay, the relay should not create a PR.

## Design Constraints

- **MCP tools are the agent interface**: Validation runs inside the `pr` tool's `exec()` function. The agent calls `pr create` and gets back either a PR URL or a validation error. No new tools needed for the basic gate.
- **GitHub is the single source of truth**: The `validate` command is configured in `loreli.yml`, committed to the repo.
- **No mocks**: Tests for the validation gate must run real commands against real workspaces, not mock `execFile`.
- **Idempotent start**: Start does not need to scaffold a `validate` key — it's optional and repo-specific.

## Proposed Solution

### Phase 1: Validation gate in the `pr` tool (M effort)

Extend the `pr` tool's `create` action in `packages/mcp/src/tools/github.js`:

```js
if (action === 'create') {
  // ... existing role + args validation ...

  // NEW: Run validation command before committing
  const validate = ctx.config?.get?.('validate');
  if (validate) {
    const { stdout, stderr } = await run(validate, { cwd, shell: true, timeout: 120000 });
    if (exitCode !== 0) {
      return {
        content: [{
          type: 'text',
          text: [
            'Validation failed. Fix the issues and try again.',
            '',
            '```',
            truncate(stdout + stderr, 4000),
            '```'
          ].join('\n')
        }],
        isError: true
      };
    }
  }

  // ... existing commitAndPush + propose flow ...
}
```

#### Config schema extension (`loreli.yml`)

```yaml
validate: "npm test && npm run lint"   # Command to run before PR creation
validate_timeout: 120000               # ms before validation is killed (default: 120s)
```

#### Relay integration (`packages/action/src/index.js`)

In `relay()`, after detecting workspace changes and before `commitAndPush()`:

```js
const validate = this.orchestrator.cfg?.get?.('validate');
if (validate) {
  const result = await run(validate, { cwd, shell: true, timeout: 120000 });
  if (result.exitCode !== 0) {
    log.warn(`relay: validation failed for ${agent.identity.name}, skipping PR`);
    // Post failure as issue comment so the review cycle can see it
    await scoped.comment(repo, issueNumber, `Validation failed:\n\`\`\`\n${result.output}\n\`\`\``);
    return; // Skip PR creation
  }
}
```

### Phase 2: Self-review prompt (optional, S effort)

Add a `self_review` config option. When enabled, the `pr` tool:

1. Runs `git diff --stat` and `git diff` in the workspace
2. Returns the diff to the agent with a self-review prompt instead of creating the PR
3. The agent reviews its own changes and calls `pr create` again with `confirmed: true`

This is a prompt-level change — the `pr` tool gains a `confirmed` boolean parameter that skips self-review on the second call.

```yaml
self_review: true   # Require agents to review their own diff before PR creation
```

## Alternatives Considered

1. **Prompt-only approach** — Update the action prompt to say "run tests before creating a PR." Rejected: agents frequently ignore soft instructions under token pressure, and there's no enforcement mechanism. The article explicitly states that prompt-only guidance fails at scale.

2. **Reviewer runs tests** — Have the reviewer agent run tests as part of its review. Rejected: this catches the same issues but much later in the cycle (after PR creation, reviewer dispatch, and reviewer analysis). The whole point is to catch trivially-fixable issues before they reach the reviewer.

3. **CI gate on PR** — Let GitHub Actions run tests on PR creation and block merge. Rejected: CI feedback takes minutes, the agent may not be watching for it, and it doesn't prevent the unnecessary reviewer dispatch. CI is complementary but not a substitute for pre-PR validation.

4. **New `validate` MCP tool** — Create a separate tool agents can call to validate. Rejected: adds an optional step agents can skip. Embedding validation in the `pr` tool makes it mandatory (when configured).

## Dependencies

- **Depends on**: PDR-001 (application legibility) for full self-validation — without runtime, validation is limited to tests/lints that don't require a running application
- **Independent minimum**: The validation gate (Phase 1) works without PDR-001 for repos where `npm test` is sufficient

## Effort Estimate

**M** — Phase 1 (validation gate) is a focused change to the `pr` tool exec function, the relay path, and the config schema. Estimated 3-5 days including tests. Phase 2 (self-review prompt) is an additional S-effort enhancement.

## Open Questions

1. **Validation timeout**: What's a reasonable default? 120 seconds covers most test suites, but large projects may need more. Should this be per-repo or per-agent?

2. **Partial validation**: Some repos may want `lint` to gate but `test` to be advisory. Should `validate` support multiple commands with individual pass/fail policies?

3. **Caching**: Running `npm test` on every `pr create` attempt could be expensive. Should Loreli cache validation results if no files changed since the last run?

4. **Self-review token cost**: Presenting a full diff to the agent for self-review consumes significant context. Should there be a diff size threshold above which self-review is skipped or summarized?
