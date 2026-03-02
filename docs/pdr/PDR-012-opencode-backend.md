# PDR-012: OpenCode Backend Integration

| Field | Value |
| ----- | ----- |
| **Status** | Draft |
| **Created** | 2026-02-22 |
| **Last Updated** | 2026-03-01 |
| **Owner** | Loreli Core Team |
| **Scope** | Add OpenCode as a fourth CLI backend |

## Executive Summary

This PDR defines how to integrate OpenCode as an additional Loreli CLI backend with provider-aware virtual identities:

- `opencode-anthropic`
- `opencode-openai`
- `opencode-google`

The integration is designed to match Loreli's current backend contracts:

1. `BackendRegistry.providers()` stays synchronous.
2. Model resolution uses existing config paths under `backends.<backend>.models.<tier>.<provider>`.
3. Workspace scaffolding is descriptor-based via static `scaffold(context)` and `workspace.prepare()`.
4. Agent runtime behavior follows existing `CliAgent` patterns (`command` string + `send()` + readiness navigation).
5. Existing proxy-aware discovery for `claude`/`codex` remains unchanged and OpenCode discovery is additive.
6. OpenCode participates in the same proxy model discovery path for Anthropic/OpenAI providers when proxy base URLs are configured.

## Problem Statement

Loreli currently supports three backends:

- `claude` (Anthropic CLI; optional proxy model discovery via `ANTHROPIC_BASE_URL`)
- `codex` (OpenAI CLI; optional proxy model discovery via `OPENAI_BASE_URL`)
- `cursor` (multi-provider via `cursor-agent --list-models`)

OpenCode can provide a second multi-provider option, but the previous draft had architectural mismatches and contradictory decisions:

- conflicting scaffolding rules,
- config shape incompatible with current config package,
- provider detection producing unsupported virtual providers,
- backend examples not matching current agent interfaces,
- unresolved merge strategy while claiming implementation readiness.

This revision resolves those issues.

## Goals

1. Add OpenCode without breaking current backend or config contracts.
2. Preserve deterministic provider/fallback behavior.
3. Preserve Loreli MCP wiring for OpenCode workspaces.
4. Keep CI deterministic while allowing real OpenCode integration tests.

## Non-Goals

1. Do not replace existing Claude/Codex/Cursor backends.
2. Do not make `providers()` asynchronous.
3. Do not add persisted non-standard MCP config keys outside OpenCode host requirements.
4. Do not introduce compatibility shims for deprecated config paths.

## Baseline Architecture Constraints

This design explicitly follows current shipped architecture:

- `packages/agent/src/backends/index.js`
  - `discover()` is async.
  - runtime discovery includes proxy model listing for `claude`/`codex` (when base URLs are configured) and CLI model listing for `cursor`.
  - `providers()` is sync.
  - `forProvider()` currently routes native providers and `cursor-*` virtual providers.
  - `oneshot()` runs discovery once and falls back across oneshot-capable backends in priority order.
- `packages/agent/src/discover.js`
  - proxy model discovery calls honor `timeouts.proxyDiscovery` from config.
- `packages/agent/src/models.js`
  - model resolution path is `backends.{backend}.models.{tier}.{provider}`.
  - env path is `backends.{backend}.env`.
- `packages/workspace/src/index.js`
  - descriptor-driven scaffold writes (`configs`, `hooks`, `files`).
  - no generic `merge: true` contract today.
- `packages/identity/src/index.js`
  - explicit `sides`, `opposites`, and `vendor()` rules for virtual providers.

## Research Summary (OpenCode)

Validated assumptions for integration:

- OpenCode model selection uses `--model provider/model`.
- OpenCode provider availability can be discovered via `opencode models`.
- OpenCode MCP servers are defined in `opencode.json` under `mcp`.
- OpenCode does not read Loreli `.mcp.json` automatically.
- Existing Claude/Codex proxy discovery (`/v1/models` with `/models` fallback) must remain intact when OpenCode is added.
- OpenCode integration should reuse the same proxy discovery contract for provider-backed model availability (not only regression-protect existing backends).

## Design Decisions

### D1. Supported OpenCode virtual providers

Loreli only emits and supports these OpenCode virtual providers:

- `opencode-anthropic`
- `opencode-openai`
- `opencode-google`

Any other provider prefixes returned by `opencode models` are ignored for orchestration capability.

Why:

- keeps identity pairing deterministic,
- avoids emitting unsupported values like `opencode-github` / `opencode-opencode`,
- matches current Loreli side/pairing semantics.

### D2. Provider and model discovery lifecycle

`OpencodeBackend.detectProviders()` runs during `BackendRegistry.discover()` and caches supported providers for later sync reads in `providers()`.

`providers()` remains synchronous and only reads cached discovery state.

Why:

- preserves current public API contracts,
- avoids async ripple effects across orchestrator, start tool, MCP tools, and tests.

### D3. Workspace scaffolding is required

OpenCode integration requires scaffolding `opencode.json` with Loreli MCP entry.

This PDR chooses one strategy:

- use backend static descriptor + backend-specific merge in the OpenCode backend implementation,
- do not add a generic `merge: true` workspace contract in this change.

Why:

- keeps the change isolated,
- avoids introducing new workspace-wide merge semantics without broader design.

### D4. Config contract for models and env

OpenCode model/env configuration follows current schema style:

- models: `backends.opencode.models.<tier>.<provider>`
- env: `backends.opencode.env`

No new top-level `models.*` contract is introduced.

### D5. Backend routing precedence

For canonical providers (`anthropic`, `openai`):

1. native backend (`claude` or `codex`) when available and not degraded,
2. `cursor` multi-provider backend,
3. `opencode` multi-provider backend.

For explicit virtual providers:

- `cursor-*` routes to `cursor`.
- `opencode-*` routes to `opencode`.

Why:

- aligns with existing discovery order semantics,
- keeps routing deterministic and transparent.

### D8. Proxy discovery alignment

OpenCode integration must preserve Loreli's existing model discovery behavior:

- `cursor` continues to discover models via `cursor-agent --list-models`.
- `claude`/`codex` continue proxy model discovery from configured base URLs (`ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`) with OpenAI-compatible `/v1/models` and `/models` fallback behavior.
- OpenCode provider detection remains `opencode models`-based and does not replace or alter proxy discovery for existing backends.
- OpenCode model discovery for `anthropic`/`openai` must also consume shared proxy discovery results when matching base URLs are configured.
- OpenCode discovery uses the same timeout key (`timeouts.proxyDiscovery`) for proxy HTTP model listing requests.
- Discovery precedence for OpenCode is deterministic: explicit config override > OpenCode runtime discovery > proxy discovery > static defaults.

### D6. Session continuity scope

Session continuity is best-effort and backend-local:

- OpenCode session ID extraction is optional.
- If unavailable, backend starts a fresh session.
- No hard failure on missing session ID.

Persistence requirements:

- if implemented, session ID must be stored in Loreli session state (same lifecycle as other backend runtime fields),
- must not rely on manual user copy/paste.

### D7. Security posture

OpenCode scaffolding will include Loreli MCP entry only. Existing workspace security controls remain unchanged:

- `.loreli/deny.sh`
- `.loreli/protect.sh`
- secretlint and scaffolding guardrails

No security regression is accepted as part of this backend addition.

## Detailed Design

### 1. New Backend: `OpencodeBackend`

**File**: `packages/agent/src/backends/opencode.js`

Class contract must match existing backends (`ClaudeBackend`, `CodexBackend`, `CursorBackend`):

- extend `CliAgent`,
- build command string in constructor,
- use `spawn()` + `_navigate()` + `send()` lifecycle,
- provide static `scaffold(context)` descriptor.

#### Constructor shape

```js
export class OpencodeBackend extends CliAgent {
  constructor(opts) {
    const provider = vendor(opts.identity?.provider ?? 'anthropic');
    const model = resolve(opts.model ?? 'balanced', 'opencode', provider, opts.config);

    super({
      ...opts,
      command: buildCommand(model, opts.cwd)
    });

    this.provider = provider;
    this.model = model;
    this._env = env('opencode', opts.config) ?? {};
    if (opts.context?.token) this._env.GITHUB_TOKEN = opts.context.token;
    this.readyTimeout = opts.readyTimeout ?? 60000;
  }
}
```

#### Provider detection

```js
static async detectProviders() {
  // Run `opencode models`.
  // Parse each non-empty line as `prefix/...`.
  // Map to supported canonical providers only.
  // Return subset of ['anthropic', 'openai', 'google'].
}
```

Mapping rules:

- `anthropic/*` -> `anthropic`
- `openai/*` -> `openai`
- `google/*` -> `google`
- `github-copilot/claude-*` -> `anthropic`
- `github-copilot/gpt-*` -> `openai`
- lines containing `gemini` -> `google`
- everything else -> ignored

#### Model discovery + proxy integration

OpenCode discovery must integrate with existing proxy model discovery behavior for shared providers:

1. Parse `opencode models` output into candidate runtime models (provider + model ID).
2. For `anthropic`/`openai`, when base URLs are configured, query shared proxy model listing (`/v1/models` with `/models` fallback) using existing auth order and `timeouts.proxyDiscovery`.
3. Merge results per provider with deterministic precedence:
   - OpenCode runtime-discovered models first,
   - proxy-discovered models as fallback for missing tier/provider candidates,
   - static defaults only when no runtime/proxy mapping exists.
4. Keep Google provider discovery sourced from OpenCode runtime output (no proxy dependency).

#### Readiness and send

Readiness is two-signal, best-effort:

1. OpenCode banner is visible,
2. input prompt appears.

On timeout, backend logs warning and proceeds consistently with existing backends.

Prompt send follows existing multiline strategy:

- single-line -> send directly via tmux,
- multi-line -> write `.loreli/task-<ts>.md` and send one-line instruction.

### 2. Registry integration

**File**: `packages/agent/src/backends/index.js`

Required changes:

1. Add built-in metadata for OpenCode binary and class path.
2. During `discover()`, when OpenCode is installed, cache supported OpenCode providers from `detectProviders()`.
3. Extend `providers()` sync expansion logic to include cached OpenCode virtual providers.
4. Extend `forProvider()` to route `opencode-*` to backend name `opencode`.
5. Keep existing `claude`/`codex` proxy discovery paths unchanged; OpenCode discovery must be additive.
6. Reuse shared proxy discovery helpers for OpenCode `anthropic`/`openai` model availability when base URLs are configured.
7. Use `timeouts.proxyDiscovery` for OpenCode proxy model discovery requests (no new timeout key).

No change:

- do not convert `providers()` to async.

### 3. Identity integration

**File**: `packages/identity/src/index.js`

Required changes:

1. Add explicit sides:
   - `opencode-anthropic` -> `yin`
   - `opencode-openai` -> `yang`
   - `opencode-google` -> `yin`
2. Add opposites:
   - `opencode-anthropic` <-> `opencode-openai`
   - `opencode-google` -> `opencode-openai`
3. Extend `vendor()` to strip both prefixes:
   - `cursor-`
   - `opencode-`

### 4. Config integration

**Files**:

- `packages/config/src/defaults.js`
- `packages/config/src/schema.js`
- `packages/config/README.md`

Required additions:

- `backends.opencode.models.fast.anthropic`
- `backends.opencode.models.fast.openai`
- `backends.opencode.models.fast.google`
- same for `balanced`, `powerful`
- optional `backends.opencode.env`
- no new timeout key; OpenCode proxy model discovery uses existing `timeouts.proxyDiscovery`

Example default shape:

```js
backends: {
  // existing backends...
  opencode: {
    models: {
      fast: { anthropic: 'claude-3-5-haiku-20241022', openai: 'gpt-5-mini', google: 'gemini-2.0-flash-exp' },
      balanced: { anthropic: 'claude-sonnet-4-5', openai: 'gpt-5.1-codex', google: 'gemini-2.0-pro-exp' },
      powerful: { anthropic: 'claude-opus-4-5', openai: 'gpt-5.2-codex', google: 'gemini-2.5-pro-exp' }
    },
    env: {}
  }
}
```

### 5. Workspace scaffolding and merge behavior

**Files**:

- `packages/agent/src/backends/opencode.js`
- `packages/workspace/src/index.js` (only if minimal helper needed)

`opencode.json` must preserve user settings. The change must update only `mcp.loreli`.

Descriptor-level intent:

```json
{
  "mcp": {
    "loreli": {
      "type": "local",
      "command": ["npx", "loreli", "mcp"],
      "environment": {
        "LORELI_SESSION": "...",
        "LORELI_AGENT": "...",
        "LORELI_REPO": "...",
        "LORELI_HOME": "...",
        "GITHUB_TOKEN": "{env:GITHUB_TOKEN}"
      },
      "enabled": true
    }
  }
}
```

Implementation requirement:

- If `opencode.json` exists and is valid JSON, deep-merge only `mcp.loreli`.
- If missing, create file.
- If malformed JSON, fail with actionable error (do not silently clobber user config).

## Standards Compliance Summary

Persisted keys introduced by this design:

- OpenCode host config key: `mcp` in `opencode.json` (host-specific, required by OpenCode).
- Loreli config keys: `backends.opencode.models.*`, `backends.opencode.env`.

This design does not introduce non-standard MCP keys in shared cross-host files.

## Testing Strategy

### Unit tests (required in CI)

**File**: `packages/agent/test/backends/opencode.test.js`

Coverage requirements:

1. `detectProviders()`
   - maps supported providers correctly,
   - ignores unsupported prefixes,
   - handles empty output,
   - handles process spawn failure.
2. command construction
   - correct `--model provider/model` formatting,
   - correct provider selection via identity vendor.
3. scaffold merge behavior
   - creates file when absent,
   - updates only `mcp.loreli` when file exists,
   - preserves unrelated user config,
   - fails on malformed JSON with actionable error.
4. readiness parser
   - true only when both signals are present,
   - timeout path is handled.
5. identity/vendor compatibility
   - `opencode-*` maps to canonical vendor for model lookup.
6. no regression in existing discovery behavior
   - existing proxy-discovery tests for `claude`/`codex` continue passing,
   - OpenCode provider detection does not suppress or overwrite existing backend discoveries.
7. OpenCode proxy discovery integration
   - OpenCode discovery consumes shared proxy model listings for `anthropic`/`openai` when base URLs are configured,
   - OpenCode discovery respects `timeouts.proxyDiscovery`,
   - OpenCode falls back to non-proxy runtime/default mappings when proxy discovery is unavailable.

### Integration tests (opt-in)

**File**: `packages/agent/test/backends/opencode.integration.test.js`

Execution policy:

- skipped by default in CI,
- enabled only when environment is prepared:
  - `OPENCODE_E2E=1`
  - `opencode` binary installed
  - authenticated `opencode models` output available

Scenarios:

1. spawn and readiness in tmux,
2. send prompt flow (single and multiline),
3. session continuity (best effort),
4. provider routing fallback paths.

### CI gate

- `pnpm test` must pass with unit suite only.
- integration suite runs in dedicated opt-in job or local pre-release validation.

## Rollout Plan

### Phase 1: Backend and config plumbing

1. Add `OpencodeBackend` skeleton and registry wiring.
2. Add identity mappings and vendor normalization updates.
3. Add config defaults/schema/README updates.
4. Add unit tests for provider detection and scaffolding.

Exit criteria:

- all unit tests pass,
- provider list includes supported OpenCode virtual providers only when discovered.

### Phase 2: Runtime behavior

1. Implement readiness and send flows.
2. Implement session continuity best-effort logic.
3. Add opt-in integration tests.

Exit criteria:

- local validated spawn/send cycle with authenticated OpenCode.

### Phase 3: Documentation and release

1. Update `packages/agent/README.md` with OpenCode setup and caveats.
2. Update changelog and release notes.
3. Keep PDR status as Draft until phase criteria complete; then set to Implemented.

## Risks and Mitigations

### R1. OpenCode CLI output drift

- **Impact**: High
- **Likelihood**: Medium
- **Mitigation**:
  - parse provider output defensively,
  - ignore unknown prefixes,
  - cover parser with sample-based unit tests.

### R2. User config clobbering in `opencode.json`

- **Impact**: High
- **Likelihood**: Medium
- **Mitigation**:
  - targeted merge on `mcp.loreli` only,
  - no full overwrite,
  - fail fast on malformed JSON.

### R3. CI flakiness from auth-dependent tests

- **Impact**: Medium
- **Likelihood**: High
- **Mitigation**:
  - keep auth-dependent tests opt-in,
  - hard gate only deterministic unit tests.

### R4. Fallback surprise for users expecting OpenCode first

- **Impact**: Low
- **Likelihood**: Medium
- **Mitigation**:
  - document fallback order,
  - support explicit backend override when needed.

### R5. Proxy discovery regression during OpenCode integration

- **Impact**: High
- **Likelihood**: Medium
- **Mitigation**:
  - treat OpenCode discovery wiring as additive only,
  - keep existing discovery/oneshot tests for proxy-backed Claude/Codex in CI,
  - add targeted regression coverage for mixed discovery state (`cursor` + proxy + OpenCode).

### R6. Divergence between OpenCode runtime models and proxy-listed models

- **Impact**: Medium
- **Likelihood**: Medium
- **Mitigation**:
  - define deterministic precedence (OpenCode runtime first, proxy fallback second),
  - test merge behavior when one source is partial,
  - log source in discovery diagnostics to ease troubleshooting.

## Open Questions

1. Should OpenCode fallback precedence remain after Cursor (`cursor` before `opencode`) or be configurable?
2. Do we need `opencode-google` in initial rollout if Google support is not universally available across environments?

## Alternatives Considered

### Alternative A: Make `providers()` async and detect OpenCode providers on-demand

Rejected because it requires broad API changes across orchestrator and MCP tools.

### Alternative B: Generic `workspace.prepare()` merge contract (`merge: true`)

Deferred. Useful long term, but out of scope for this backend-first integration.

### Alternative C: Support every OpenCode provider prefix as virtual provider

Rejected. It creates identity/model/fallback ambiguity and weakens deterministic orchestration.

## Success Criteria

### Functional

- OpenCode backend can be discovered and spawned.
- Supported virtual providers are emitted accurately.
- `opencode.json` contains Loreli MCP entry without clobbering user settings.
- Model resolution uses `backends.opencode.models.<tier>.<provider>`.
- Explicit `opencode-*` provider requests route to OpenCode backend.
- Existing proxy discovery for `claude`/`codex` remains functional after OpenCode integration.
- OpenCode `anthropic`/`openai` model discovery integrates with shared proxy model discovery when base URLs are configured.

### Non-Functional

- No breaking changes to existing backends.
- Unit coverage for new backend code >= 90%.
- CI default path remains deterministic.
- Documentation updated across config and agent package READMEs.

## Revision History

| Date | Version | Author | Notes |
| ---- | ------- | ------ | ----- |
| 2026-02-22 | 1.0 | System | Initial draft |
| 2026-02-22 | 2.0 | System | Expanded implementation details |
| 2026-02-22 | 3.0 | Codex | Consistency pass: resolved contradictions, aligned with current backend/config/workspace contracts |
| 2026-03-01 | 3.1 | Codex | Updated to align with current proxy model discovery and timeout contract (`timeouts.proxyDiscovery`) |
| 2026-03-01 | 3.2 | Codex | Clarified that OpenCode must integrate shared proxy discovery (not only preserve existing backend behavior) |
