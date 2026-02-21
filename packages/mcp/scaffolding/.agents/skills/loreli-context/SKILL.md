---
name: loreli-context
description: Use when modifying unfamiliar code, investigating patterns, or reviewing PRs — resolves code to its full decision chain via git blame, PR history, issue tracking, and discussion threads
---

# Loreli Context

## Overview

Loreli maintains a complete decision chain for every line of code: commits link to PRs, PRs link to issues, and issues link to planning discussions. This skill teaches you how to query that chain.

**Core principle:** Understand why code exists before changing it.

## When to Use

- Before modifying code you did not write
- When encountering a pattern or convention you do not understand
- When reviewing PRs with unclear rationale
- Before making architectural decisions (check what has been tried before)
- When debugging to understand historical context of a module

## CLI Commands

All commands are run in the terminal via the loreli CLI:

### Blame — "Why was this line written?"

```bash
loreli tools context --action blame --file <path> --line <N>
```

Traces a specific line to the commit that created it, the PR that landed it, the issue it addressed, and the discussion where it was planned. Includes agent traces if available.

### History — "What decisions shaped this file?"

```bash
loreli tools context --action history --file <path> --limit <N>
```

Returns recent commits touching a file with their associated PRs. Default limit is 10. Use this to understand the evolution of a module before making changes.

### Search — "What do we know about X?"

```bash
loreli tools context --action search --query "<keywords>"
```

Searches across issues, PRs, and discussions for matching content. Use this to find prior discussions about a concept, pattern, or decision.

### Patterns — "What recurring review themes exist?"

```bash
loreli tools context --action patterns --category <category>
```

Shows recurring feedback patterns across PR reviews and plan discussion verdicts. Categories: naming, architecture, testing, documentation, performance, security. Each pattern lists its source refs as `PR #N` or `Discussion #N` so you can trace feedback origin. Check this before submitting PRs to avoid known issues.

## Documentation Requirements

When working on code, maintain these documentation standards:

### Architectural Changes

If you add new packages, modules, or change data flow:

- Create or update architecture diagrams in `docs/`
- Explain the decision and alternatives considered
- Link back to the discussion/issue where the change was planned

### Error Handling

If you add new error handling:

- Document each error with resolution steps
- Steps must be followable by anyone regardless of skill level
- Include the error message, cause, and fix

### API Documentation

If you add exported functions, endpoints, or tool definitions:

- Document parameters, return shapes, and error behavior
- Update the package README

## Lore Maintenance

- When decisions change, update the relevant docs
- Link docs to the discussion/issue where the decision was made
- Use `loreli tools context --action search` to find existing docs before creating new ones
