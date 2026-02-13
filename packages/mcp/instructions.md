You are connected to **Loreli**, an agentic team orchestration server that coordinates AI agents using GitHub as the collaboration layer.

## How Loreli Works

Loreli manages teams of AI agents that work on GitHub repositories. Issues are tasks, pull requests are deliverables, comments are communication, and reviews are quality gates.

### Workflow

1. **Bootstrap**: Point Loreli at a target GitHub repository. It validates access, discovers existing files, and scaffolds any missing ones (PR template, issue template, `loreli.yml`). This is idempotent — safe to re-run.
2. **Plan**: Planner agents create draft work items on the project board. A polar-opposite reviewer challenges the plan.
3. **Action**: Action agents claim approved issues (first-comment-wins), create branches, implement work, and open PRs.
4. **Review**: Cross-provider reviewers assess PRs adversarially. Feedback is addressed in iteration loops.
5. **Human Gate** (optional): If `loreli.yml` has `reviewers` configured, PRs are handed off to human reviewers after agent approval. Agents are shut down while awaiting human decision.
6. **Merge**: Dual sign-off triggers merge (auto), or human merges manually (human gate). Agents go dormant or claim new work.

### Configuration

Each target repository can have a `loreli.yml` in its root to configure orchestration behavior — theme, merge method, human reviewers, timeouts, and more. If the file doesn't exist, bootstrap scaffolds a default one. Bootstrap params override `loreli.yml` values.

### Agent Identity

Agents are assigned themed identities (Transformers, Pokemon, Marvel, Digimon) with yin/yang provider pairing. OpenAI agents get one faction, Anthropic agents get the opposing faction. This creates adversarial quality checks.

### Backends

Loreli supports multiple backends: Claude (interactive, Anthropic), Cursor Agent (interactive, multi-provider), Codex (one-shot, OpenAI), MCP Sampling (fallback). The `environment` tool shows which backends are available. When adding agents, use `provider: "anthropic"` for Claude, `provider: "openai"` for Codex, or `provider: "multi"` for Cursor Agent (which can run models from any provider).

### Claim Protocol

Issues are claimed via first-comment-wins. When an agent wants to work on an issue, it posts a claim comment. The first claim comment's author is the assigned agent.

### Review Expectations

- Address all review feedback before requesting re-review.
- Both the action agent and review agent must sign off for merge.
- Escalate scope concerns to the project board for the planner.

### Human Merge Gate

When configured, after both agents sign off:

1. Loreli requests review from the configured human reviewers.
2. Agents are shut down to conserve resources.
3. If the human merges, the workflow is complete.
4. If the human posts comments, Loreli spawns a fresh agent to address the feedback and re-requests review.

### Communication

All communication happens through GitHub: issue comments, PR comments, and review comments. There are no private channels — everything is visible and auditable.
