# Agentic Team Orchestration — Introducing Loreli

## Context

The upcoming [Fully Agentic Development Process](https://tdl.gdcorp.tools/docs/products/ai/agentic-coding/fully-agentic/) TDL guidance describes the organizational and process changes needed to transition from AI-assisted development to fully agentic development — treating AI agents as development colleagues rather than code-generation utilities. It calls out specific practices:

- **Agent-assisted review** as the primary review layer before human involvement
- **Review-optional workflows** for well-tested, non-critical changes once confidence is established
- **Self-verification tooling** — comprehensive test suites, containerized environments, integration test frameworks agents can execute independently
- **Agentic task assignment** — agents owning the entire implementation cycle from requirements to PR
- **Agent-as-colleague methodology** — coaching agents through feedback rather than manually fixing their output
- **Cost optimization** — right-sizing models to tasks, breaking work into focused pieces

We've been building a system that implements these practices as coordinated infrastructure. This write-up explains what it is, how it aligns with existing policy, and where we believe a compliance/security conversation is needed before broader adoption.

## What We've Built

**Loreli** is an open-source agentic team orchestration system that coordinates multiple AI coding agents using GitHub as the single collaboration layer. It's exposed as a local MCP (Model Context Protocol) server, meaning any MCP-compatible IDE or tool (Cursor, Claude Desktop, VS Code, etc.) can invoke it.

Where the Fully Agentic Development Process document describes the *methodology*, Loreli provides the *infrastructure* that automates it.

### How It Maps to the Fully Agentic Process

| Fully Agentic Process Guidance | Loreli Implementation |
|---|---|
| **Agentic task assignment** — agents own the entire cycle from requirements to PR | Planner agents create structured plans in GitHub Discussions. Approved plans are promoted to issues. Action agents claim issues, create branches, implement work, and open PRs autonomously. |
| **Agent-as-colleague** — provide feedback and let agents iterate | Review agents post structured PR feedback. Action agents address comments and re-request review. Feedback loops iterate until dual sign-off. Coaching happens through GitHub's native review interface. |
| **Agent-assisted review** as the primary layer before humans | Cross-provider adversarial review is built in. An OpenAI agent reviews Anthropic agent work (and vice versa). Human review only engages after agent review passes. |
| **Review-optional workflows** for well-tested changes | Configurable HITL: `hitl: false` (agents merge after dual sign-off) or `hitl: true` (agents hand off to human reviewers and shut down). Teams choose their confidence level. |
| **Self-verification tooling** — agents execute tests independently | Each agent runs in an isolated git worktree with its own MCP configuration. Agents run tests, linters, and builds as part of their implementation cycle. |
| **Cognitive load management** — agents include PR summaries explaining approach | Every agent-created PR includes a summary explaining the approach, key decisions, and how it addresses the issue. Machine-readable markers provide structured metadata without cluttering the visible content. |
| **Cost optimization** — right-size models to tasks | Configurable model tiers (`fast`, `balanced`, `powerful`) mapped to each backend. Simpler review tasks can use cheaper models while complex implementation uses more capable ones. |
| **Pattern consistency** — agents learn from your codebase | Agents receive project-specific `AGENTS.md` rules, `loreli.yml` configuration, and MCP tools scoped to the repository. Workspace deny hooks prevent agents from bypassing established patterns. |

### How It Works

Loreli manages a team of AI agents through GitHub's native primitives:

| GitHub Primitive | Loreli Usage |
|---|---|
| **Discussions** | Plans — agents create structured plans, opposing agents review them |
| **Issues** | Tasks — approved plans are promoted to issues, agents claim them |
| **Pull Requests** | Deliverables — agents implement work, open PRs, iterate on feedback |
| **PR Reviews** | Quality gates — cross-provider adversarial reviews |
| **Comments** | Communication — all agent communication is visible and auditable |
| **Labels** | Attribution — every artifact is labeled with provider, model, and role |

The workflow follows a structured pipeline:

1. **Bootstrap** — Point Loreli at a GitHub repo. It discovers existing files and scaffolds any missing configuration (idempotent, safe to re-run).
2. **Plan** — A planner agent creates a plan discussion. An opposing-provider reviewer challenges it. The planner revises; a tiebreaker resolves stalemates. Approved plans become issues.
3. **Action** — An action agent claims an issue, creates a branch, implements the work, and opens a PR.
4. **Adversarial Review** — A reviewer from an opposing AI provider (OpenAI vs. Anthropic) reviews the PR. Feedback loops iterate until dual sign-off.
5. **Human In The Loop (HITL)** (optional, configurable) — After agent approval, PRs can be handed off to human reviewers. Agents shut down while awaiting human decision.
6. **Merge** — Dual sign-off triggers auto-merge, or humans merge manually.

### What Blessed Tooling Does It Use?

Loreli **only orchestrates GoDaddy-approved AI tooling**:

| Backend | Provider | Access Via | Description |
|---|---|---|---|
| **Claude Code** | Anthropic | GoCode / GoCaaS | Interactive agent, stays running in tmux session |
| **Codex** | OpenAI | GoCode / GoCaaS | One-shot execution, output relayed by orchestrator |
| **Cursor Agent** | Multi-provider | Cursor (licensed) | Multi-provider via Cursor's model routing |
| **MCP Sampling** | MCP client | MCP protocol | Fallback: uses MCP host's sampling API |

All LLM traffic flows through the same GoCode/GoCaaS infrastructure that individual developers already use. Loreli does not introduce new model endpoints, API keys, or proxy layers. It launches the same CLI binaries (`claude`, `codex`, `cursor-agent`) that developers run manually.

### Security Posture

| Concern | Loreli's Approach |
|---|---|
| **State storage** | GitHub is the single source of truth. No local state files, no databases, no file locking. Any machine with a `GITHUB_TOKEN` can participate. |
| **Authentication** | Standard GitHub PAT with `repo` scope — the same token developers already use. No additional auth systems. |
| **Agent isolation** | Each agent runs in its own git worktree and tmux pane. Agents are denied access to `gh` CLI and `curl` by default via workspace deny hooks, preventing direct GitHub API manipulation outside Loreli's controlled tool surface. |
| **Auditability** | Every agent action produces a GitHub artifact (comment, review, label). Machine-readable HTML comment markers embed metadata without affecting visible content. Full audit trail lives in the repository. |
| **No secrets in code** | `GITHUB_TOKEN` is passed via environment variables, never committed. Agents inherit the token from the orchestrator process. |
| **No custom protocols** | Uses standard MCP (stdio transport) for IDE integration and standard GitHub REST/GraphQL APIs for all operations. |
| **Agent attribution** | Every artifact is labeled with `loreli`, `loreli:<provider>`, `model:<name>`, and `loreli:<role>` labels. You can always tell what was produced by an agent and which model produced it. |
| **Human override** | Configurable Human In The Loop (HITL). When enabled, no code merges without human approval. Agents are killed while awaiting human review to prevent resource waste. |

### What Makes This Different from Single-Agent Coding

| Single-Agent (Agentic Coding) | Multi-Agent Orchestration (Loreli) |
|---|---|
| One developer + one AI assistant | Multiple AI agents working in parallel |
| Human reviews AI output | AI agents review each other (cross-provider) |
| Developer drives the workflow | System drives the workflow; humans set objectives and HITL merges |
| No coordination between agents | Structured claim protocol, planning discussions, signoff requirements |
| Ad-hoc, session-based | Persistent sessions, detachable, resumable |

## Where We Think Guidance Is Needed

The Fully Agentic Development Process document provides excellent methodology guidance, but several areas remain unaddressed when that methodology is implemented as automated infrastructure. We believe the following warrant discussion before deploying to production repositories:

1. **MHSD Security Certification** — The ML/AI standards state that "new AI agent capabilities" require security certification. Loreli introduces multi-agent orchestration as a new capability class. We believe a security review is appropriate even though it only orchestrates already-approved tooling.

2. **Token Scope & Access** — Loreli uses a single `GITHUB_TOKEN` with `repo` scope. Should there be guidance on token scope limits for automated multi-agent systems? Should we use a GitHub App or service account rather than a personal token for orchestrated workflows?

3. **Rate Limits & Resource Consumption** — Multiple agents hitting GitHub APIs and LLM endpoints concurrently. Loreli has built-in rate limit tracking with automatic 429 backoff, but should there be organizational guardrails on concurrent agent count or LLM token budgets?

4. **Code Attribution & IP** — The [Acceptable Use of Generative AI Tools](https://godaddy.service-now.com/gdep?id=gdep_kb_article&sysparm_article=KB0017786) policy covers individual AI tool usage. Does it extend to systems that orchestrate multiple agents producing code autonomously? Label tracking provides attribution, but the policy may need explicit language for orchestrated workflows.

5. **Merge Authority** — The Fully Agentic Process document discusses "review-optional workflows" for well-tested changes. When `merge.hitl: false` is configured, Loreli allows agents to merge code after dual agent sign-off without human approval. Should there be a policy position on whether fully autonomous merge is acceptable, or should HITL always be required for production branches?

6. **Tech Radar Positioning** — Agentic Coding is ADOPT. The Fully Agentic Development Process is being added to TDL. Agentic *orchestration infrastructure* (the tooling that automates the process) doesn't have a Tech Radar entry yet. We'd recommend submitting one at EXPERIMENT stage.

## Next Steps

We're happy to:

- Walk through a live demo of the orchestration workflow
- Provide the full source for security review (it's an open-source Node.js monorepo)
- Submit a security certification request if that's the appropriate process
- Draft a Tech Radar entry for Agentic Orchestration
- Collaborate on extending the Fully Agentic Development Process documentation to cover orchestration infrastructure

**Slack**: #ai-godaddy (for general discussion), #security (for compliance questions)
**Email**: grc-security-assessments@godaddy.com (for security certification)
