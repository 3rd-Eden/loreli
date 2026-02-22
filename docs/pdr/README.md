# Pre-Development Reviews (PDR)

Gap analysis capturing capability gaps relative to Loreli's current state. Each PDR includes requirements and a proposed solution that respects Loreli's design philosophy. Sources include [OpenAI's Harness Engineering article](https://openai.com/index/harness-engineering/) and the [Attractor specification](https://github.com/strongdm/attractor/blob/main/attractor-spec.md).

## Design Philosophy

Every proposed solution honors these Loreli principles:

- **GitHub is the single source of truth** — no local state files, no databases, no file locking
- **MCP tools are the agent interface** — agents interact through Loreli's MCP tool surface, not direct CLI
- **Deny hooks enforce boundaries** — agents operate within controlled tool surfaces
- **Open source mindset** — reuse existing packages, extract reusable features into new packages
- **Idempotent start** — discover what exists, scaffold what's missing, safe to re-run
- **Cross-provider adversarial review** — yin/yang pairing creates quality checks
- **No mocks** — test against real implementations and public APIs
- **Themed identity** — agents have distinct identities for attribution and auditability

## Priority Matrix

| PDR | Title | Priority | Effort | Status |
|-----|-------|----------|--------|--------|
| [PDR-001](PDR-001-application-legibility.md) | Application Legibility | P0 | XL | Draft |
| [PDR-002](PDR-002-self-review-loop.md) | Self-Review Loop | P0 | M | Implemented |
| [PDR-003](PDR-003-knowledge-architecture.md) | Knowledge Architecture | P1 | L | Draft |
| [PDR-004](PDR-004-entropy-management.md) | Entropy Management | P1 | L | Draft |
| [PDR-005](PDR-005-long-running-tasks.md) | Long-Running Tasks | P1 | S | Draft |
| [PDR-006](PDR-006-architecture-enforcement.md) | Architecture Enforcement | P2 | L | Draft |
| [PDR-007](PDR-007-knowledge-capture.md) | Knowledge Capture | P2 | L | Draft |
| [PDR-008](PDR-008-metrics-evaluation.md) | Metrics and Evaluation | P2 | M | Draft |
| [PDR-009](PDR-009-non-blocking-merge.md) | Non-Blocking Merge | P3 | S | Draft |
| [PDR-010](PDR-010-agent-readable-errors.md) | Agent-Readable Errors | P3 | S | Draft |
| [PDR-011](PDR-011-workflow-resilience.md) | Workflow Resilience | P1 | L | Draft |
| [PDR-012](PDR-012-opencode-backend.md) | OpenCode Backend Integration | P1 | M | Draft |

## Dependency Graph

```mermaid
graph TD
  PDR001["PDR-001: App Legibility"] --> PDR002["PDR-002: Self-Review Loop"]
  PDR003["PDR-003: Knowledge Arch"] --> PDR004["PDR-004: Entropy Mgmt"]
  PDR003 --> PDR007["PDR-007: Knowledge Capture"]
  PDR006["PDR-006: Arch Enforcement"] --> PDR010["PDR-010: Agent Errors"]
  PDR004 --> PDR008["PDR-008: Metrics"]
  PDR005["PDR-005: Long-Running"] -.->|"enhances"| PDR001
  PDR009["PDR-009: Non-Blocking Merge"] -.->|"enhances"| PDR004
  PDR011["PDR-011: Workflow Resilience"] -.->|"overlaps"| PDR005
  PDR011 -.->|"overlaps"| PDR008
  PDR011 -.->|"overlaps"| PDR009
  PDR012["PDR-012: OpenCode Backend"] -.->|"enhances"| PDR002
  PDR012 -.->|"complements"| PDR001
```

**PDR-001** (application legibility) unlocks **PDR-002** (self-review) because agents need to be able to run tests and the app locally before the self-review gate is meaningful. **PDR-003** (knowledge architecture) is foundational for both **PDR-004** (entropy management needs quality grades as a destination) and **PDR-007** (knowledge capture needs a structured docs directory to write into). **PDR-011** (workflow resilience) overlaps with **PDR-005** (crash recovery complements stall detection), **PDR-008** (structured events feed into metrics), and **PDR-009** (merge retry is a subset of orchestration retry). **PDR-012** (OpenCode backend) enhances **PDR-002** (adds another backend for self-review validation) and complements **PDR-001** (OpenCode agents can leverage runtime validation).

## What Loreli Already Does Well

For context, Loreli has strong coverage in several areas the article emphasizes:

- **Cross-provider adversarial review** — Loreli's yin/yang pairing is more structured than what the article describes
- **GitHub as collaboration layer** — All artifacts are visible, auditable GitHub primitives
- **Agent isolation via worktrees** — Each agent gets its own git clone with isolated state
- **Configurable Human In The Loop (HITL)** — Flexible trust levels per team (`hitl: false` vs `hitl: true`)
- **Identity and attribution** — Themed identities, labels, and machine-readable markers for full traceability
- **Stall detection** — Three-tier escalation (nudge, warning, kill) with configurable timeouts
- **Planning workflow** — Structured planning with adversarial review before implementation begins
- **Agent relay** — Auto-commit/push/PR-creation when agents complete work
