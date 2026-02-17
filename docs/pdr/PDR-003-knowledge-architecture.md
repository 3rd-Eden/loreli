# PDR-003: Knowledge Architecture

| Field | Value |
|-------|-------|
| **Priority** | P1 |
| **Status** | Draft |
| **Effort** | L |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "We made repository knowledge the system of record" |

## Problem Statement

The Harness Engineering article describes a structured knowledge system where AGENTS.md is a ~100-line table of contents pointing agents to deeper sources of truth in a structured `docs/` directory. This directory contains design docs (with verification status and core beliefs), execution plans (active and completed, versioned), quality grades per domain, product specs, and reference materials. Plans are first-class versioned artifacts checked into the repository. Mechanical enforcement via CI validates that the knowledge base is up to date, cross-linked, and correctly structured. A recurring "doc-gardening" agent scans for stale documentation and opens fix-up PRs.

The article explicitly warns against the "one big AGENTS.md" approach, noting that it:
- Is hard to verify mechanically (no coverage, freshness, or ownership checks)
- Rots instantly into a graveyard of stale rules
- Provides non-guidance when everything is "important"
- Crowds out the task, code, and relevant docs from the agent's context

Loreli today scaffolds a minimal set of files into target repos via bootstrap (`packages/mcp/src/tools/bootstrap.js`): PR template, issue templates, `loreli.yml`, MCP configs, and `package.json` with the loreli dependency. Plans live ephemerally in GitHub Discussions (`packages/planner/src/index.js`) — when a plan is approved, it is promoted to issues, but the plan discussion itself is not versioned into the repo as a permanent artifact. There is no structured knowledge directory, no quality scoring, no doc freshness enforcement, and no doc-gardening mechanism.

Agents operating on target repos receive context from their prompts (`packages/*/prompts/*.md`) and whatever the target repo already has (its own AGENTS.md, README, etc.). Loreli does not shape or scaffold the target repo's knowledge structure.

## Current State

### Bootstrap scaffolding (`packages/mcp/src/tools/bootstrap.js`)

The `REQUIRED` manifest currently scaffolds:
- `.github/pull_request_template.md` (from `scaffolding/pull-request.md`)
- `.github/ISSUE_TEMPLATE/` (config.yml, task.yml)
- `loreli.yml`

Plus implicit scaffolding:
- `package.json` with loreli devDependency
- `.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`
- GitHub labels (`loreli`, `loreli:planner`, etc.)

No `docs/` directory, no AGENTS.md, no knowledge structure.

### Planner workflow (`packages/planner/src/index.js`)

- Plans are GitHub Discussions in the "Loreli" category
- Approval promotes discussions to issues via `scoped.open()`
- Parent/child linking via markers and sub-issues
- Plan content exists only as discussion body + comments — not as repo files
- No mechanism to persist plans as versioned markdown

### Agent prompts (`packages/*/prompts/*.md`)

Five Mustache templates: `planner.md`, `plan-reviewer.md`, `tiebreaker-reviewer.md`, `reviewer.md`, `action.md`. These are Loreli's own prompts, not the target repo's knowledge structure. They provide task context but not project knowledge.

## Requirements

1. **R1: Structured docs/ scaffold** — Bootstrap must scaffold a `docs/` directory structure into target repos, following the progressive disclosure pattern: a root index, subdirectories for design docs, execution plans, quality grades, and references.

2. **R2: AGENTS.md as table of contents** — Bootstrap must scaffold a concise AGENTS.md (~100 lines) that serves as a map pointing to `docs/` subdirectories, not an encyclopedia. If an AGENTS.md already exists, bootstrap must not overwrite it (idempotent discovery).

3. **R3: Execution plans as versioned artifacts** — When the planner promotes a plan from Discussion to issues, it must also commit the plan content as a markdown file under `docs/exec-plans/active/`. When all issues from a plan are merged, the plan must be moved to `docs/exec-plans/completed/`.

4. **R4: Quality grades** — Bootstrap must scaffold a `docs/QUALITY.md` template that defines a grading structure (domains, layers, letter grades or numeric scores). Agents and humans can update grades as the codebase evolves.

5. **R5: Doc-gardening mechanism** — Loreli must provide a way to scan the knowledge base for staleness and inconsistency. This can be a new agent role (`gardener`), a recurring scheduled task, or a tool that the planner invokes after a planning cycle.

6. **R6: Cross-link validation** — Links within the `docs/` structure must be mechanically validatable. Bootstrap should scaffold a CI job or script that checks for broken internal links and missing referenced files.

7. **R7: Progressive disclosure in agent context** — Agent prompts should reference the target repo's knowledge structure. When a `docs/` directory exists, action agents should be directed to consult it before implementing.

8. **R8: Idempotent scaffolding** — All knowledge scaffolding must follow the existing bootstrap pattern: discover what exists, scaffold only what's missing. Running bootstrap twice must not duplicate or overwrite files.

## Design Constraints

- **GitHub is the single source of truth**: All knowledge artifacts are committed to the target repo, not stored in Loreli's session storage or local files.
- **Idempotent bootstrap**: Bootstrap discovers existing files and only creates missing ones. Existing AGENTS.md, docs/, or quality grades are preserved.
- **Open source mindset**: The scaffolded knowledge structure should be useful independently of Loreli — it should benefit any team using the target repo, not just Loreli-orchestrated agents.
- **MCP tools are the agent interface**: Plan promotion to versioned files uses the `plan` tool's promote flow, which already uses `hub.write()` for GitHub file creation.

## Proposed Solution

### Extended bootstrap scaffolding

Add new entries to the `REQUIRED` manifest in `packages/mcp/src/tools/bootstrap.js`:

```
scaffolding/
  AGENTS.md                    — Table-of-contents AGENTS.md template
  docs/
    README.md                  — Index: what's in each subdirectory
    design-docs/
      index.md                 — Design doc registry (title, status, owner)
    exec-plans/
      active/
        .gitkeep
      completed/
        .gitkeep
      index.md                 — Plan registry (number, status, link)
    QUALITY.md                 — Quality grade template (domains × layers)
    references/
      .gitkeep
```

#### AGENTS.md template (scaffolded)

```markdown
# Agent Instructions

This file is a map, not a manual. Consult the linked resources for detail.

## Knowledge Base

| Resource | Location | Description |
|----------|----------|-------------|
| Architecture | `docs/design-docs/` | Design decisions, ADRs, core beliefs |
| Plans | `docs/exec-plans/` | Active and completed execution plans |
| Quality | `docs/QUALITY.md` | Domain quality grades and gap tracking |
| References | `docs/references/` | Third-party docs, LLM-formatted guides |

## Working Agreements

<!-- Add project-specific rules, naming conventions, and patterns here -->

## Development

<!-- Add build, test, and deploy commands here -->
```

### Plan promotion to versioned artifacts

Extend the planner's promote flow (`packages/planner/src/index.js`) to commit plan content:

1. When a plan discussion is promoted to issues, also call `hub.write()` to create `docs/exec-plans/active/plan-{number}.md` with the discussion body
2. The plan file includes metadata: discussion number, creation date, issues created, status
3. When the review workflow's `land()` detects that all issues from a plan are merged, move the plan file to `docs/exec-plans/completed/` via hub

### Doc-gardening

Introduce a `gardener` role (or make it a mode of the existing `planner` role) that can be dispatched on a schedule or via the `start_planning` tool with an explicit gardening objective. The gardener:

1. Reads `docs/` structure
2. Checks for broken internal links
3. Identifies docs not updated in N commits
4. Opens targeted fix-up PRs (one per stale doc, small and auto-mergeable)

This reuses the existing planner infrastructure (GitHub Discussions for planning, issues for tasks, PRs for fixes) rather than introducing new primitives.

### Quality grades template

`docs/QUALITY.md` provides a matrix of domains (e.g. authentication, payments, UI) and layers (types, config, service, tests, docs) with grades (A-F or numeric). Agents and humans update grades after completing work. The gardener validates that grades reflect recent changes.

## Alternatives Considered

1. **Knowledge in loreli.yml** — Store knowledge structure config in loreli.yml rather than scaffolding files. Rejected: the knowledge itself (design docs, plans, quality grades) must be in the repo as readable files, not as config. Config can reference the structure, but the content must be versioned markdown.

2. **External knowledge base** — Use a wiki, Notion, or Confluence for project knowledge. Rejected: violates "GitHub is the single source of truth" and makes knowledge illegible to agents (they can only see repo-local files).

3. **Auto-generated AGENTS.md** — Generate AGENTS.md from the docs/ structure on every commit. Rejected: overwriting AGENTS.md removes human-authored content. Instead, scaffold a template and let the team extend it.

4. **Discussion-only plans** — Keep plans in Discussions and never commit them. Rejected: discussions are ephemeral in practice — they're hard to search, can't be linked from code, and don't show in `git log`. Versioned plan files provide permanence and discoverability.

## Dependencies

- **Foundation for**: PDR-004 (entropy management needs quality grades), PDR-007 (knowledge capture needs a docs/ destination)
- **Independent of**: PDR-001, PDR-002 — can be implemented without runtime or self-review

## Effort Estimate

**L** — Requires new scaffolding templates, bootstrap manifest extension, planner promote flow changes, gardener role design, quality grade template, and documentation. Estimated 1-2 weeks.

## Open Questions

1. **AGENTS.md ownership**: If a target repo already has a detailed AGENTS.md, should Loreli append a "Knowledge Base" section or leave it entirely alone? The idempotent pattern says "don't overwrite," but a pointer section would be valuable.

2. **Plan file format**: Should plan files be plain markdown or structured frontmatter (YAML header with metadata, markdown body)? Frontmatter enables programmatic queries but adds parsing complexity.

3. **Quality grade granularity**: How many domains and layers should the template define? Too many creates busywork; too few loses signal. Should the template be generic or ask the user to define domains during bootstrap?

4. **Gardener scheduling**: How often should the gardener run? Options: after every merge, on a cron schedule, or manually via `start_planning` with a gardening objective. The article mentions "regular cadence" but doesn't specify.

5. **Cross-repo knowledge**: Some projects span multiple repos. Should the knowledge structure support cross-repo references, or should each repo be self-contained?
