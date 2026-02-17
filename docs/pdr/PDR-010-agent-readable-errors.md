# PDR-010: Agent-Readable Errors

| Field | Value |
|-------|-------|
| **Priority** | P3 |
| **Status** | Draft |
| **Effort** | S |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Enforcing architecture and taste" |

## Problem Statement

The Harness Engineering article emphasizes that custom linter error messages are designed for agent consumption: "Because the lints are custom, we write the error messages to inject remediation instructions into agent context." This means every violation becomes self-correcting — the agent sees the error, reads the remediation, and fixes the issue without additional prompting or human intervention.

Loreli today has two enforcement mechanisms, and neither provides agent-readable error messages:

1. **Deny hooks** (`packages/workspace/src/index.js`, `denyScript()`) block CLI commands by exiting with code 2. The deny script writes no output — the agent sees that the command was blocked but receives no explanation of why, what alternative exists, or how to accomplish the task through approved channels.

2. **MCP tool validation** (`packages/mcp/src/tools/github.js`) returns error objects with `isError: true` and a text message. These messages are functional ("create requires title, body, and head") but not remediation-oriented — they say what's wrong but not how to fix it in context.

The result: when an agent is blocked, it wastes tokens guessing what happened and how to work around it. For deny hooks specifically, agents may try the blocked command multiple times, attempt variant syntax, or give up entirely — all because the error provides no guidance.

## Current State

### Deny hook script (`packages/workspace/src/index.js`, lines 90-108)

```bash
INPUT=$(cat)
CMD=$(echo "$INPUT" | jq -r '.tool_input.command // .command // empty' 2>/dev/null)
FIRST=$(echo "$CMD" | awk '{print $1}')

case "$FIRST" in
  gh|curl) exit 2 ;;
  *) exit 0 ;;
esac
```

No error message. No stderr output. Just exit code 2.

### MCP tool error responses (`packages/mcp/src/tools/github.js`)

```js
// Typical error pattern:
return {
  content: [{ type: 'text', text: 'create requires title, body, and head.' }],
  isError: true
};
```

Messages describe the validation failure but don't provide remediation. An agent seeing "Agent context not available" must reason about what context means and how to obtain it.

### Claude Code hook error handling

Claude Code surfaces PreToolUse hook stderr to the agent in its error response. If the deny script wrote to stderr, Claude would relay it. Currently, nothing is written.

### Cursor Agent hook error handling

Cursor Agent surfaces beforeShellExecution hook output similarly. The `.cursor/hooks.json` configuration (`packages/workspace/src/index.js`, `cursorHooks()`) defines the hook but the deny script produces no output.

## Requirements

1. **R1: Deny hook error messages** — Every blocked command must produce a stderr message explaining: (a) what was blocked, (b) why it was blocked, and (c) what the agent should do instead. Messages must be specific to the blocked command.

2. **R2: Remediation format standard** — All Loreli error messages (deny hooks, MCP tool errors, validation failures) must follow a consistent format that LLMs can reliably parse and act on.

3. **R3: Command-specific alternatives** — Each blocked command must map to specific Loreli MCP tool alternatives. For example: `gh pr create` maps to the `pr` tool; `curl` for GitHub API maps to the `read` tool; `gh issue list` maps to the `read` tool.

4. **R4: MCP tool error enhancement** — Existing MCP tool error messages must be enhanced with remediation guidance. Instead of "create requires title, body, and head," the message should include an example of the correct invocation.

5. **R5: Configurable deny messages** — When `agents.disallowedTools` is extended with custom commands in `loreli.yml`, the error messages must be configurable per command.

6. **R6: Error message testing** — Deny hook error messages must be tested — verifying that each blocked command produces the correct remediation text.

## Design Constraints

- **MCP tools are the agent interface**: Error messages point agents toward MCP tools as the alternative to blocked commands.
- **Deny hooks enforce boundaries**: Error messages explain the boundary, not just enforce it. The goal is to redirect, not frustrate.
- **No mocks**: Tests must exercise real deny hook scripts with real shell execution.
- **Themed identity**: Error messages are not themed — they are functional and consistent across all agent identities.

## Proposed Solution

### Enhanced deny script

Replace the silent deny script with one that writes remediation to stderr:

```bash
#!/bin/bash
# .loreli/deny.sh — Loreli agent command deny hook
# Blocks commands whose first token matches the deny list.
# Exit 2 = block. Writes remediation to stderr for agent context.

INPUT=$(cat)
CMD=$(echo "$INPUT" | jq -r '.tool_input.command // .command // empty' 2>/dev/null)
FIRST=$(echo "$CMD" | awk '{print $1}')

case "$FIRST" in
  gh)
    cat >&2 <<'REMEDIATION'
[BLOCKED] gh — Direct GitHub CLI access is not permitted in Loreli workspaces.

WHY: All GitHub operations must go through Loreli's MCP tools so that
agent identity, labels, and machine-readable markers are applied
automatically. Direct gh commands bypass this stamping.

INSTEAD, use these Loreli MCP tools:
  - pr (action: "create") — Create a pull request
  - pr (action: "review") — Submit a PR review
  - comment — Post a comment on your current work item
  - read — Read any issue, PR, or discussion by number
  - plan — Manage plan discussions

EXAMPLE: To create a PR, call the pr tool:
  { "action": "create", "title": "...", "body": "...", "head": "my-branch" }
REMEDIATION
    exit 2 ;;
  curl)
    cat >&2 <<'REMEDIATION'
[BLOCKED] curl — Direct HTTP requests are not permitted in Loreli workspaces.

WHY: External HTTP requests bypass Loreli's controlled tool surface
and may interact with APIs in ways that are not auditable or stamped
with agent identity.

INSTEAD, use Loreli MCP tools:
  - read — Read any issue, PR, or discussion (covers GitHub API needs)
  - comment — Post content to GitHub
  - For non-GitHub HTTP needs, describe what you need in a comment
    and the orchestrator will assist.
REMEDIATION
    exit 2 ;;
  *) exit 0 ;;
esac
```

### Dynamic deny script generation

Update `denyScript()` in `packages/workspace/src/index.js` to accept a remediation map:

```js
const DEFAULT_REMEDIATION = {
  gh: [
    '[BLOCKED] gh — Direct GitHub CLI access is not permitted.',
    '',
    'INSTEAD, use Loreli MCP tools:',
    '  - pr (action: "create") — Create a pull request',
    '  - pr (action: "review") — Submit a PR review',
    '  - comment — Post a comment on your work item',
    '  - read — Read any issue, PR, or discussion'
  ].join('\n'),
  curl: [
    '[BLOCKED] curl — Direct HTTP requests are not permitted.',
    '',
    'INSTEAD, use Loreli MCP tools:',
    '  - read — Read issues, PRs, and discussions',
    '  - comment — Post content to GitHub'
  ].join('\n')
};
```

The `denyScript(denied, remediation)` function generates case arms with heredoc remediation for each command. Custom commands from `agents.disallowedTools` use a generic message unless a specific remediation is provided.

### Remediation format standard

All Loreli error messages follow this format:

```
[CATEGORY] summary — one-line description

WHY: Explanation of the constraint (1-2 sentences).

INSTEAD: What the agent should do (specific tool names, parameters).

EXAMPLE: Concrete invocation showing the correct approach.
```

Categories: `BLOCKED`, `INVALID`, `FAILED`, `MISSING`.

### MCP tool error enhancement

Update error messages in `packages/mcp/src/tools/github.js`:

```js
// Before:
return { content: [{ type: 'text', text: 'create requires title, body, and head.' }], isError: true };

// After:
return {
  content: [{
    type: 'text',
    text: [
      '[INVALID] pr create — Missing required parameters.',
      '',
      'REQUIRED: title (string), body (string), head (string)',
      'OPTIONAL: base (string, defaults to "main")',
      '',
      'EXAMPLE:',
      '  { "action": "create", "title": "Add user auth", "body": "Implements #42...", "head": "optimus-0/issue-42" }'
    ].join('\n')
  }],
  isError: true
};
```

### Config extension for custom commands

```yaml
agents:
  disallowedTools:
    - gh
    - curl
    - wget
  remediation:
    wget: "Use the Loreli MCP tools for data retrieval. wget is not needed."
```

## Alternatives Considered

1. **Agent training** — Train agents to know that `gh` and `curl` are blocked via prompt instructions. Rejected: agents under token pressure forget instructions. Error messages at the point of failure are more reliable than upfront instructions.

2. **Silent blocking with retry** — Block the command silently and let the agent figure it out. Rejected: this is the current behavior, and it wastes tokens on failed retry attempts and workaround exploration.

3. **Allow with logging** — Allow the commands but log them for auditing. Rejected: this defeats the purpose of the deny hooks. Blocked commands bypass Loreli's stamping and auditability model.

4. **Generic error message** — Use a single generic message for all blocked commands: "This command is blocked. Use MCP tools instead." Rejected: generic messages don't help the agent know which specific MCP tool to use. Command-specific remediation is significantly more effective.

## Dependencies

- **Enhanced by**: PDR-006 (architecture enforcement defines the error format standard that this PDR implements for deny hooks)
- **Independent of**: All other PDRs — can be implemented standalone as a quick win

## Effort Estimate

**S** — Requires updating `denyScript()` to include remediation text, enhancing MCP tool error messages, and adding tests. All changes are localized to `packages/workspace/src/index.js` and `packages/mcp/src/tools/github.js`. Estimated 1-2 days.

## Open Questions

1. **Stderr visibility**: Do all agent backends surface stderr from hooks to the agent? Claude Code does via PreToolUse hooks. Cursor Agent likely does via beforeShellExecution. Codex behavior is less clear. This needs verification per backend.

2. **Message length**: Long remediation messages consume agent context. Should there be a character limit? The current proposals are ~500 characters per command, which is reasonable.

3. **Internationalization**: Should error messages support multiple languages? Probably not for v1 — English is sufficient for LLM consumption.

4. **Dynamic tool discovery**: Should error messages be dynamically generated to list only the tools available in the current session? This would prevent recommending tools the agent doesn't have access to.
