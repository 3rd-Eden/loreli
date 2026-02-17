# PDR-008: Metrics and Evaluation

| Field | Value |
|-------|-------|
| **Priority** | P2 |
| **Status** | Draft |
| **Effort** | M |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — throughput tracking and quality grading |

## Problem Statement

The Harness Engineering article provides concrete metrics: "roughly 1,500 pull requests... an average throughput of 3.5 PRs per engineer per day, and surprisingly the throughput has increased as the team has grown." They track quality grades per domain over time and maintain evaluation harnesses to measure agent effectiveness. These metrics inform investment decisions — where to improve tooling, which domains need attention, and whether changes are helping.

Loreli's `team_status` MCP tool provides a point-in-time snapshot: active agents, open issues/PRs, review loop state, and rate limit consumption. But it has no memory — there is no historical tracking, no throughput trending, no quality grading over time, and no evaluation harnesses. Without metrics, teams cannot answer basic questions: "Are we getting faster?" "Is quality improving?" "Which agent backend produces better results?" "How many review rounds do PRs typically require?"

## Current State

### `team_status` tool (`packages/mcp/src/tools/`)

Returns a JSON snapshot:
- Active agents (name, role, state, backend)
- Open loreli issues (number, title, state, claimed-by)
- Open PRs (number, title, head, review state)
- Review loop state (watched PRs, rounds, reviewer assignments)
- Rate limit status (remaining, limit, reset time)

No historical data. No aggregation. No trending.

### Label tracking

Every artifact gets labels: `loreli`, `loreli:<provider>`, `model:<name>`, `loreli:<role>`. These enable filtering via GitHub search but not time-series analysis.

### Logging (`packages/log/`)

Structured JSON logs to `~/.loreli/loreli.log`. Contains lifecycle events (spawn, kill, dispatch, merge) with timestamps. Useful for debugging but not designed for metrics aggregation.

## Requirements

1. **R1: Event logging for metrics** — Every significant orchestration event must be recorded in a structured, append-only format suitable for aggregation. Events include: issue created, issue claimed, PR opened, review submitted (with event type), PR merged, agent spawned, agent killed.

2. **R2: Throughput metrics** — Loreli must track and report: PRs merged per day, time from issue creation to PR merge (lead time), number of review rounds per PR, agent utilization (active time / total time).

3. **R3: Quality metrics** — Loreli must track: first-pass approval rate (PRs approved without changes-requested), review feedback volume per PR, validation gate pass/fail rate (per PDR-002), gardening PR frequency (per PDR-004).

4. **R4: Historical storage** — Metrics must be stored in the target repo as a committed file (not in Loreli's session storage or external services). This enables version control, cross-machine access, and GitHub-as-single-source-of-truth.

5. **R5: Reporting tool** — A `metrics` MCP tool (or extension of `team_status`) must provide time-range queries: "throughput this week," "average review rounds this month," "lead time trend."

6. **R6: Per-backend comparison** — Metrics must be queryable by backend/provider, enabling comparison: "Claude vs Codex first-pass approval rate," "average tokens per PR by model."

7. **R7: No external dependencies** — Metrics collection and reporting must not require external services (Prometheus, Grafana, DataDog). The system must be self-contained within the repo and Loreli's MCP tools.

## Design Constraints

- **GitHub is the single source of truth**: Metrics data lives in the target repo as committed files. Not in local databases, not in external services.
- **MCP tools are the agent interface**: Metrics are queried via MCP tools (for agents that need to make data-informed decisions) and CLI commands (for human dashboards).
- **Open source mindset**: The metrics format should be a standard like JSONL or CSV so external tools can consume it if desired.
- **No mocks**: Metrics tests must exercise real event recording and aggregation.

## Proposed Solution

### Event log format

A JSONL (JSON Lines) file committed to the target repo at `docs/metrics/events.jsonl`:

```jsonl
{"event":"pr_merged","pr":42,"agent":"optimus-0","provider":"openai","model":"gpt-5.1-codex","rounds":2,"lead_time_ms":3600000,"timestamp":"2026-02-15T10:30:00Z"}
{"event":"pr_merged","pr":43,"agent":"starscream-0","provider":"anthropic","model":"claude-sonnet-4.5","rounds":1,"lead_time_ms":1800000,"timestamp":"2026-02-15T11:45:00Z"}
{"event":"validation_failed","agent":"optimus-0","reason":"test-failure","timestamp":"2026-02-15T12:00:00Z"}
```

JSONL is chosen over JSON arrays because it supports append-only writes without parsing the entire file — critical for concurrent agents.

### Event recording in workflows

Extend existing workflow code to emit events at key points:

| Event | Recorded In | Fields |
|-------|-------------|--------|
| `issue_created` | Planner `promote()` | issue, plan_discussion |
| `issue_claimed` | Action `claim()` | issue, agent, provider |
| `pr_opened` | PR tool `create` | pr, issue, agent, provider, model |
| `review_submitted` | PR tool `review` | pr, event (APPROVE/REQUEST_CHANGES), reviewer, provider |
| `pr_merged` | Review `land()` | pr, issue, agent, reviewer, rounds, lead_time_ms |
| `agent_spawned` | Orchestrator `spawn()` | agent, role, provider, backend |
| `agent_killed` | Orchestrator `kill()` | agent, reason, uptime_ms |
| `validation_failed` | PR tool `create` (PDR-002) | agent, reason |
| `gardening_pr` | Gardener (PDR-004) | pr, rule_id, files |

### Metrics aggregation

A new `loreli/metrics` package reads `events.jsonl` and computes aggregations:

```js
import { Metrics } from 'loreli/metrics';

const m = new Metrics({ repo, hub });
await m.load(); // Read events.jsonl from repo

m.throughput('week');     // { prs_merged: 12, avg_lead_time_ms: 2400000 }
m.quality('month');       // { first_pass_rate: 0.75, avg_rounds: 1.8 }
m.compare('provider');    // { openai: { ... }, anthropic: { ... } }
m.trend('lead_time_ms', 'week', 4); // Last 4 weeks of lead time
```

### MCP tool: `metrics`

```js
metrics: {
  title: 'Metrics',
  description: 'Query orchestration metrics. Shows throughput, quality, and agent effectiveness over time.',
  schema: {
    type: 'object',
    properties: {
      period: { enum: ['day', 'week', 'month', 'all'], description: 'Time period for aggregation.' },
      dimension: { enum: ['throughput', 'quality', 'comparison', 'trend'], description: 'Metric dimension.' }
    }
  }
}
```

### Periodic commits

Events are buffered in memory during an orchestration session and committed to the repo at natural checkpoints (after merge, after gardening cycle, on session end). This avoids excessive commits while ensuring data durability.

## Alternatives Considered

1. **External metrics service** — Push events to Prometheus/Grafana/DataDog. Rejected: adds infrastructure dependencies, violates single-source-of-truth, and requires network access that may not be available in all environments.

2. **GitHub-only metrics** — Derive all metrics from GitHub API queries (PR merge dates, review counts, label filters). Rejected: GitHub API queries are rate-limited and don't capture Loreli-specific events (validation failures, agent spawn/kill, stall detections). The event log provides richer data.

3. **Session-local metrics** — Store metrics in `~/.loreli/metrics/`. Rejected: not versioned, not shared across machines, not accessible to agents. Repo-committed files honor the single-source-of-truth principle.

4. **Database storage** — Use SQLite or similar for structured queries. Rejected: adds a dependency and violates the repo-as-truth principle. JSONL is simple, appendable, and queryable with basic JavaScript.

## Dependencies

- **Enhanced by**: PDR-004 (gardening metrics), PDR-002 (validation gate pass/fail tracking)
- **Independent of**: PDR-001, PDR-003, PDR-005 — can be implemented without other PDRs

## Effort Estimate

**M** — Requires a new `loreli/metrics` package, event emission hooks in existing workflows, JSONL format definition, aggregation logic, MCP tool, and periodic commit logic. Estimated 1 week.

## Open Questions

1. **Event log size**: JSONL files grow indefinitely. Should Loreli rotate logs (e.g. monthly files: `events-2026-02.jsonl`) or prune old entries?

2. **Privacy**: Event logs contain agent names, model names, and PR numbers. Is this sensitive? Should there be an option to anonymize or redact?

3. **Real-time vs batch**: Should metrics be queryable in real-time (from buffered events) or only after commit? Real-time is more useful but adds complexity.

4. **Dashboard format**: Should `metrics` return plain text, JSON, or markdown-formatted tables? Markdown tables render well in MCP clients; JSON enables programmatic use.

5. **Comparison fairness**: Comparing providers requires controlling for task difficulty. A provider that gets harder tasks will have worse metrics. Should tasks be tagged with difficulty for fair comparison?
