# loreli/agent

Agent lifecycle management with pluggable backends, session persistence, and role-based prompt templating.

## API Reference

### Agent (Base Class)

Abstract base class for all backends. Extends `EventEmitter`.

```js
import { Agent } from 'loreli/agent';

const agent = new Agent({ identity, role: 'action', cwd: '/path/to/repo' });
agent.state;           // 'idle' | 'spawned' | 'working' | 'standby' | 'reviewing' | 'dormant'
await agent.spawn();   // Start the agent
await agent.send(msg); // Deliver work
await agent.capture(); // Read latest output
await agent.stop();    // Graceful shutdown
```

### CliAgent

Tmux-managed CLI agent. Each agent gets its own pane in the `loreli` tmux session.

```js
import { CliAgent } from 'loreli/agent';

const agent = new CliAgent({
  identity, role: 'action', cwd: '/path/to/repo',
  command: 'claude --model claude-sonnet-4-20250514',
  oneshot: false  // true for codex-style one-shot backends
});

await agent.spawn();    // Creates tmux pane, sends command
await agent.send(msg);  // tmux send-keys
await agent.capture();  // tmux capture-pane
await agent.alive();    // tmux pane alive check
await agent.stop();     // kill pane
```

### Backend Hierarchy

```mermaid
graph TD
  Agent["Agent (abstract, EventEmitter)"]
  CliAgent["CliAgent (tmux-managed)"]
  Claude["ClaudeBackend (interactive)"]
  Cursor["CursorBackend (interactive, multi-provider)"]
  Codex["CodexBackend (one-shot)"]
  Copilot["CopilotBackend (placeholder)"]
  Sampling["SamplingBackend (MCP sampling API)"]
  CodexMcp["CodexMcpBackend (codex --mcpserver)"]

  Agent --> CliAgent
  Agent --> Sampling
  Agent --> CodexMcp
  CliAgent --> Claude
  CliAgent --> Cursor
  CliAgent --> Codex
  CliAgent --> Copilot
```

### Backends

#### ClaudeBackend

Interactive backend using the `claude` CLI. Stays running in a tmux pane. Communicates via `send-keys`/`capture-pane`. Provider: `anthropic`.

```js
import { ClaudeBackend } from 'loreli/agent';

const agent = new ClaudeBackend({
  identity, role: 'action', cwd: '/path/to/repo',
  model: 'balanced'  // resolves to claude-sonnet-4-20250514
});
```

#### CursorBackend

Interactive backend using the `cursor-agent` CLI. Multi-provider — runs models from Anthropic, OpenAI, Google, and others. Supports `--model`, `--workspace`, and prompt-as-argument.

Loreli model identifiers are mapped to cursor-agent names:

| Loreli Model | Cursor Model |
|-------------|-------------|
| `claude-sonnet-4-20250514` | `sonnet-4.5` |
| `claude-opus-4-20250514` | `opus-4.5` |
| `gpt-4o-mini` | `gpt-4o-mini` |
| `gpt-4o` | `gpt-4o` |
| `o3` | `o3` |

Unknown model names are passed through directly, so cursor-specific names like `gemini-3-pro` or `opus-4.6-thinking` work out of the box.

```js
import { CursorBackend } from 'loreli/agent';

const agent = new CursorBackend({
  identity, role: 'action', cwd: '/path/to/repo',
  model: 'powerful',            // resolves via loreli model system
  prompt: 'Implement the REST API'  // optional initial prompt
});

// agent.command → 'cursor-agent --model opus-4.5 --workspace /path/to/repo "Implement the REST API"'
```

#### CodexBackend

One-shot backend using the `codex` CLI. Executes a single task and exits. Pane uses `remain-on-exit` so output is preserved. Provider: `openai`.

```js
import { CodexBackend } from 'loreli/agent';

const agent = new CodexBackend({
  identity, role: 'action', cwd: '/path/to/repo',
  model: 'fast'  // resolves to gpt-4o-mini
});
```

#### SamplingBackend

MCP sampling API backend. Used as fallback when no CLI binaries are available but an MCP client supports `sampling/createMessage`. Does not use tmux.

```js
import { SamplingBackend } from 'loreli/agent';

const agent = new SamplingBackend({
  identity, role: 'action', cwd: '/path/to/repo'
});
```

#### CodexMcpBackend

Uses `codex --mcpserver` to start Codex as an MCP server. Communicates via the MCP protocol over stdio rather than tmux. Does not use tmux.

```js
import { CodexMcpBackend } from 'loreli/agent';

const agent = new CodexMcpBackend({
  identity, role: 'action', cwd: '/path/to/repo'
});
```

### Session

Tracks runtime state. Persisted to disk for resilience.

```js
import { Session } from 'loreli/agent';

const session = new Session({
  identity: { name: 'optimus-0', provider: 'openai' },
  role: 'action', backend: 'claude', paneId: '%3'
});

session.transition('working');
session.toJSON();
await session.save('/path/to/file.json');
```

**States**: `spawned` -> `working` -> `standby` -> `reviewing` -> `awaiting_human` -> `dormant`

#### Session State Machine

```mermaid
stateDiagram-v2
    [*] --> spawned
    spawned --> working
    working --> standby
    working --> reviewing
    standby --> working
    reviewing --> working: feedback
    reviewing --> awaiting_human: human gate
    awaiting_human --> working: rework
    awaiting_human --> dormant: human merges
    working --> dormant
    reviewing --> dormant
```

#### Merge Gate Fields

When the human merge gate is active, sessions track additional state:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `reviewers` | `string[]` | `[]` | GitHub usernames assigned as human reviewers |
| `agentApprovals` | `Array<{name, provider, timestamp}>` | `[]` | Agent approval records |
| `gatedAt` | `string\|null` | `null` | ISO timestamp when human gate was activated |

### Role

Loads and renders prompt templates with Mustache variables.

```js
import { Role } from 'loreli/agent';

const role = new Role('action');
const prompt = await role.prompt({
  name: 'optimus-0', repo: 'owner/repo',
  faction: 'autobots', provider: 'openai'
});
```

**Valid roles**: `planner`, `action`, `reviewer`

### BackendRegistry

Discovers available backends at startup by checking which CLI binaries exist on PATH.

```js
import { BackendRegistry } from 'loreli/agent';

const registry = new BackendRegistry();
await registry.discover();

registry.available();   // [{ name, provider, binary, type }]
registry.providers();   // ['anthropic', 'openai', 'multi']
registry.has('cursor'); // true if cursor-agent is installed
registry.has('claude'); // true if claude is installed

// Dynamic registration
registry.register('custom', CustomBackend, { provider: 'custom', type: 'interactive' });
```

The registry auto-detects these built-in backends:

| Name | Binary | Provider | Type |
|------|--------|----------|------|
| `claude` | `claude` | `anthropic` | interactive |
| `codex` | `codex` | `openai` | one-shot |
| `cursor` | `cursor-agent` | `multi` | interactive |
| `copilot` | `copilot-cli` | `unknown` | interactive |

### Storage

Persistent session files in `~/.loreli/`.

```js
import { Storage } from 'loreli/agent';

const storage = new Storage({ home: process.env.LORELI_HOME });
await storage.init('session-id');
await storage.save('session-id', 'optimus-0', agentData);
const data = await storage.load('session-id', 'optimus-0');
const agents = await storage.agents('session-id');
const sessions = await storage.sessions();
```

### Model Aliases

Loreli provides human-friendly model aliases that resolve to provider-specific identifiers.

```js
import { models } from 'loreli/agent';

models.resolve('fast', 'openai');       // 'gpt-4o-mini'
models.resolve('powerful', 'anthropic'); // 'claude-opus-4-20250514'
models.resolve('gpt-4o', 'openai');     // 'gpt-4o' (passthrough)
```

| Alias | Anthropic | OpenAI |
|-------|-----------|--------|
| `fast` | claude-sonnet-4-20250514 | gpt-4o-mini |
| `balanced` | claude-sonnet-4-20250514 | gpt-4o |
| `powerful` | claude-opus-4-20250514 | o3 |

### Model Display Names

Convert full API model identifiers to human-readable labels. Used by the label tracking system to create readable `model:*` GitHub labels.

```js
import { models } from 'loreli/agent';

models.display('claude-sonnet-4-20250514');  // 'claude-sonnet-4'
models.display('claude-opus-4-20250514');    // 'claude-opus-4'
models.display('gpt-4o-mini');              // 'gpt-4o-mini'
models.display('gpt-4o');                   // 'gpt-4o'
models.display('o3');                       // 'o3'

// Unknown models: strips trailing date suffix
models.display('claude-sonnet-5-20260101');  // 'claude-sonnet-5'

// No date suffix: returned unchanged
models.display('gemini-3-pro');              // 'gemini-3-pro'
```

| Full Identifier | Display Name |
|----------------|-------------|
| `claude-sonnet-4-20250514` | `claude-sonnet-4` |
| `claude-opus-4-20250514` | `claude-opus-4` |
| `gpt-4o-mini` | `gpt-4o-mini` |
| `gpt-4o` | `gpt-4o` |
| `o3` | `o3` |

## Fallback Strategies

| Environment | Strategy |
|-------------|----------|
| 2+ providers | Yin/Yang cross-provider review |
| 1 provider, 2+ models | Cross-model review |
| 1 provider, 1 model | Fresh instance review |
| No CLIs, MCP client | MCP Sampling |
| Nothing available | Error with guidance |

## Session Persistence

Agents are spawned detached — they survive orchestrator shutdown. State is persisted to `~/.loreli/sessions/<id>/`:

```
~/.loreli/sessions/<id>/
  config.json           (repo, theme, strategy)
  agents/
    optimus-0.json      (identity, state, paneId)
  registry.json         (name tracking)
  logs/
    orchestrator.log
    optimus-0.log
```
