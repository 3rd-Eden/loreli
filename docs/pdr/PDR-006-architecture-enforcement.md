# PDR-006: Architecture Enforcement

| Field | Value |
|-------|-------|
| **Priority** | P2 |
| **Status** | Draft |
| **Effort** | L |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Enforcing architecture and taste" |

## Problem Statement

The Harness Engineering article describes a rigid architectural model where each business domain is divided into fixed layers with strictly validated dependency directions and a limited set of permissible edges. These constraints are enforced mechanically via custom linters and structural tests — not by reviewer judgment alone. "Taste invariants" like structured logging, naming conventions, file size limits, and platform reliability requirements are encoded as custom lints. Crucially, lint error messages inject remediation instructions into agent context, so violations become self-correcting.

The article frames this as an early prerequisite, not a late-stage optimization: "This is the kind of architecture you usually postpone until you have hundreds of engineers. With coding agents, it's an early prerequisite: the constraints are what allows speed without decay."

Loreli today provides deny hooks (`packages/workspace/src/index.js`) that block specific CLI commands (`gh`, `curl`), and reviewer prompts (`packages/review/prompts/reviewer.md`) that check for correctness, docs, tests, performance, security, and DX. But these are behavioral constraints and review criteria — not architectural enforcement. There is no mechanism to define dependency layer rules, validate file structure, enforce naming conventions, or run custom lints before or during agent work. The deny hooks also provide no error messages — they simply exit with code 2 (block), leaving the agent without remediation guidance.

## Current State

### Deny hooks (`packages/workspace/src/index.js`, lines 90-108)

```bash
case "$FIRST" in
  gh|curl) exit 2 ;;
  *) exit 0 ;;
esac
```

- Exit code 2 blocks the command
- No error message, no explanation, no alternative suggested
- Agent sees "command blocked" but not why or what to do instead

### Reviewer prompt (`packages/review/prompts/reviewer.md`)

Checks six dimensions: correctness, documentation, testing, performance, security, DX. These are review-time checks, not pre-commit or CI enforcement. They catch issues after the PR is created.

### Config: `agents.disallowedTools` (`packages/config/src/defaults.js`)

```js
agents: { disallowedTools: ['gh', 'curl'] }
```

Only blocks CLI commands. No concept of architectural rules, dependency layers, or structural constraints.

## Requirements

1. **R1: Structural rules definition** — Target repos must have a place to define architectural rules: which modules can import from which, dependency direction constraints, and layer boundaries. These must be machine-readable.

2. **R2: Pre-PR lint gate** — Loreli must run configurable lint checks before PR creation (complementing PDR-002's validation gate). Lint failures must block the PR and return actionable output.

3. **R3: Agent-readable error messages** — All enforcement mechanisms (deny hooks, lints, structural checks) must produce error messages that explain what was violated and how to fix it. Messages should be formatted for LLM consumption (clear, concise, with specific remediation steps).

4. **R4: Taste invariant framework** — Target repos must be able to define "taste invariants" — rules about naming, file size, import style, logging format, etc. — that are checked mechanically, not by reviewer judgment.

5. **R5: Scaffolded lint configuration** — Bootstrap should scaffold a baseline lint configuration when creating a new target repo, similar to how it scaffolds PR templates and issue templates.

6. **R6: Custom lint extensibility** — Teams must be able to add project-specific lints beyond the baseline. The framework must support custom rules without modifying Loreli's core.

7. **R7: CI integration** — Lint rules should be runnable in CI (GitHub Actions) as well as locally, providing a safety net when agents bypass the local gate.

## Design Constraints

- **Open source mindset**: Prefer existing lint tools (ESLint, dependency-cruiser, oxlint) over building custom lint infrastructure. Loreli should configure existing tools, not replace them.
- **MCP tools are the agent interface**: Lint results flow back through the `pr` tool's error responses (per PDR-002's validation gate). No separate "lint" tool is needed.
- **Idempotent bootstrap**: Lint config scaffolding follows the discover-then-scaffold pattern.
- **GitHub is the single source of truth**: Rule definitions live in the target repo (`.eslintrc`, `dependency-cruiser` config, etc.), not in Loreli config.

## Proposed Solution

### Bootstrap-scaffolded lint configuration

Bootstrap gains awareness of common lint tools and scaffolds configuration when absent:

| Tool | Config File | Purpose |
|------|-------------|---------|
| ESLint | `.eslintrc.json` | Code style, naming, import rules |
| dependency-cruiser | `.dependency-cruiser.cjs` | Module dependency direction enforcement |
| Custom | `.loreli/rules.json` | Loreli-specific taste invariants |

The scaffolded configs encode a sensible baseline. Teams extend them per-project.

### Dependency layer enforcement via dependency-cruiser

[dependency-cruiser](https://github.com/sverweij/dependency-cruiser) is a proven open-source tool for validating module dependency rules. Bootstrap scaffolds a baseline config:

```js
// .dependency-cruiser.cjs (scaffolded baseline)
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true }
    }
  ],
  options: {
    doNotFollow: { path: 'node_modules' }
  }
};
```

Teams extend with domain-specific layer rules:

```js
{
  name: 'types-no-import-service',
  comment: 'Types layer must not import from Service layer',
  severity: 'error',
  from: { path: '^src/types/' },
  to: { path: '^src/services/' }
}
```

### Taste invariants via `.loreli/rules.json`

For rules not covered by existing lint tools, Loreli provides a lightweight rule format:

```json
{
  "rules": [
    {
      "id": "file-size",
      "description": "No file exceeds 500 lines",
      "check": "wc -l < 500",
      "glob": "src/**/*.js",
      "remediation": "Split this file into smaller modules. Extract related functions into a new file under the same directory."
    },
    {
      "id": "node-prefix",
      "description": "Built-in imports must use node: prefix",
      "pattern": "^import .+ from '(fs|path|os|url|util|crypto|child_process|http|https)'",
      "glob": "**/*.js",
      "remediation": "Add the 'node:' prefix to this import. Example: change \"import { readFile } from 'fs'\" to \"import { readFile } from 'node:fs'\"."
    }
  ]
}
```

A new `loreli/lint` package scans files against these rules and returns results with embedded remediation.

### Agent-readable error format

All enforcement mechanisms produce errors in a standard format:

```
[RULE_ID] file:line — description
REMEDIATION: specific fix instructions

Example:
[node-prefix] src/utils/io.js:3 — Built-in imports must use node: prefix
REMEDIATION: Change "import { readFile } from 'fs'" to "import { readFile } from 'node:fs'"
```

This format is designed for LLM consumption: the rule ID enables tracking, the file:line enables targeted fixes, and the remediation provides the exact action to take.

### Integration with validation gate (PDR-002)

The `validate` command in `loreli.yml` can include lint commands:

```yaml
validate: "npx dependency-cruiser src && npx eslint src && loreli lint"
```

This chains existing tools with Loreli's custom rule checker.

### Enhanced deny hooks

Update `denyScript()` in `packages/workspace/src/index.js` to write error messages to stderr before exiting:

```bash
case "$FIRST" in
  gh)
    echo "BLOCKED: Direct 'gh' CLI access is denied in Loreli workspaces." >&2
    echo "REMEDIATION: Use the Loreli MCP tools instead:" >&2
    echo "  - 'pr' tool to create PRs and submit reviews" >&2
    echo "  - 'comment' tool to post comments" >&2
    echo "  - 'read' tool to read issues, PRs, and discussions" >&2
    exit 2 ;;
  curl)
    echo "BLOCKED: Direct 'curl' access is denied in Loreli workspaces." >&2
    echo "REMEDIATION: Use the Loreli MCP tools for GitHub operations." >&2
    echo "If you need to fetch external resources, describe what you need" >&2
    echo "and the orchestrator will assist." >&2
    exit 2 ;;
  *) exit 0 ;;
esac
```

## Alternatives Considered

1. **Custom AST-based lint engine** — Build a lint engine from scratch that parses JavaScript ASTs. Rejected: ESLint, oxlint, and Biome already do this well. Building a custom engine violates the open source mindset.

2. **Reviewer-only enforcement** — Rely on the reviewer agent to enforce architecture. Rejected: review is late in the cycle and depends on the reviewer's attention. Mechanical enforcement catches violations earlier and consistently.

3. **AI-powered lint** — Use LLM sampling to evaluate code against rules. Rejected: non-deterministic, expensive, and slow. Mechanical rules are cheap, fast, and reproducible.

4. **Loreli-specific config format** — Define all rules in `loreli.yml`. Rejected: this creates a parallel config system. Teams should use standard tool configs (`.eslintrc`, `.dependency-cruiser.cjs`) that work with or without Loreli.

## Dependencies

- **Complements**: PDR-002 (validation gate provides the enforcement point; this PDR provides the rules)
- **Enhances**: PDR-010 (agent-readable errors — this PDR defines the error format that PDR-010 standardizes)
- **Independent of**: PDR-001, PDR-003, PDR-004

## Effort Estimate

**L** — Requires lint scaffolding templates, `.loreli/rules.json` schema and checker, deny hook error messages, dependency-cruiser config templates, and integration with the validation gate. Estimated 1-2 weeks.

## Open Questions

1. **Language support**: The proposed rules assume JavaScript/Node.js. How should the framework extend to TypeScript, Python, Go, or other languages? Should Loreli be language-aware or delegate entirely to language-specific tools?

2. **Rule severity**: Should rules support `error` (blocks PR) vs `warning` (advisory) severity levels? Warnings provide signal without blocking throughput.

3. **Rule evolution**: How should rules change over time? Should the gardener (PDR-004) propose new rules based on patterns it observes?

4. **Performance**: Running lint on every `pr create` call adds latency. Should lint results be cached or run incrementally (only on changed files)?

5. **Bootstrapping existing repos**: How should bootstrap handle repos that already have `.eslintrc` or other lint configs? Merge? Skip? Suggest additions?
