# PDR-012: OpenCode Backend Integration

**Status**: Draft  
**Created**: 2026-02-22  
**Author**: System  
**Stakeholders**: Loreli Core Team

---

## Executive Summary

This PDR defines the integration of **OpenCode** as a fourth backend into Loreli's multi-agent orchestration system, alongside existing backends (Claude, Codex, Cursor). OpenCode will be registered as a **multi-provider backend** that dynamically detects available providers based on user authentication, enabling users to access models from Anthropic, OpenAI, and Google through a single unified interface.

### Key Integration Points
- **Backend Type**: TUI-based CLI agent (like Claude, Codex, Cursor)
- **Provider Model**: Multi-provider with dynamic detection via `opencode models`
- **Virtual Providers**: `opencode-anthropic`, `opencode-openai`, `opencode-google`
- **Authentication**: User-managed via `opencode auth login` (Loreli does not handle)
- **Model Selection**: Dynamic based on authenticated providers
- **Yin/Yang Assignment**: `opencode-anthropic` → yin, `opencode-openai` → yang, `opencode-google` → yin
- **MCP Discovery**: Requires scaffolding `opencode.json` with Loreli MCP entry (OpenCode does NOT auto-discover `.mcp.json` files)

---

## Problem Statement

### Current State
Loreli supports three CLI-based backends:
1. **Claude**: Native Anthropic provider
2. **Codex**: Native OpenAI provider  
3. **Cursor**: Multi-provider backend (detects providers via environment variables)

Each backend requires separate CLI installations and authentication. Users who want cross-provider testing must install and configure multiple tools.

### Opportunity
OpenCode provides:
- **Unified authentication**: Single auth flow supports GitHub Copilot, direct API keys, and OpenCode Zen
- **Multi-provider access**: One CLI accesses Anthropic, OpenAI, Google, and more
- **Model routing**: Transparent routing through GitHub Copilot or direct provider APIs
- **Consistent interface**: Same command structure across all providers

### Integration Goals
1. Register OpenCode as a multi-provider backend in Loreli's `BackendRegistry`
2. Dynamically detect available providers based on user's authentication state
3. Support yin/yang adversarial review workflows with OpenCode agents
4. Maintain zero breaking changes to existing backends
5. Provide seamless fallback when native backends are unavailable

---

## Research & Discovery

### OpenCode CLI Interface

#### Installation & Setup
```bash
# Install via npm (or other methods)
npm install -g @opencode/cli

# Authenticate (user responsibility, not Loreli's)
opencode auth login

# List available models (depends on auth state)
opencode models
```

#### Command Structure
```bash
opencode [project] --model provider/model [options]
```

**Key flags**:
- `--model provider/model`: Required. Format is `provider/model` (e.g., `anthropic/claude-sonnet-4-5`)
- `--session <id>`: Optional. Resumes existing session (extracted from `Session ID:` in output)
- `--agent <name>`: Optional. Selects specialized agent (default: general-purpose)
- `--project <path>`: Optional. Working directory (defaults to `cwd`)

**No separate `--provider` flag exists**. Provider is part of the model string.

#### Provider Detection
The `opencode models` command outputs available models in `provider/model` format:

```
opencode/big-pickle
opencode/gpt-5-nano
github-copilot/claude-sonnet-4.5
github-copilot/gpt-5.1-codex
github-models/meta/llama-3.3-70b-instruct
anthropic/claude-opus-4-5
openai/gpt-5.2-codex
google/gemini-2.0-flash-exp
```

**Provider mapping logic**:
- Parse each line, extract provider prefix before first `/`
- Group by canonical provider name:
  - `anthropic/*` or `github-copilot/claude-*` → `anthropic`
  - `openai/*` or `github-copilot/gpt-*` → `openai`
  - `google/*` or `*gemini*` → `google`
  - `opencode/*` → `opencode` (OpenCode Zen models)
  - `github-models/*` → `github` (GitHub Models marketplace)

**Implementation**: `OpencodeBackend.detectProviders()` spawns `opencode models`, parses output, returns array of canonical provider names.

#### TUI Readiness Signals

OpenCode TUI becomes ready when:
1. **ASCII art banner** appears (contains "OpenCode" text)
2. **Input prompt** appears: `> ` (greater-than sign followed by space)

**Timeout**: 30 seconds sufficient for config loading and MCP server initialization.

**Implementation**: `OpencodeBackend.ready()` uses regex patterns to detect banner and prompt in pane output.

#### Authentication Model

OpenCode supports multiple authentication methods **simultaneously**:
1. **GitHub Copilot OAuth**: User authenticates with GitHub, accesses models via Copilot routing
2. **Direct Provider API Keys**: User provides `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, etc.
3. **OpenCode Zen**: User subscribes to OpenCode's hosted models

**Loreli's Role**:
- **Do NOT handle OpenCode authentication**: Users manage via `opencode auth login`
- **Do NOT inject provider API keys**: OpenCode reads from its own auth config (`~/.local/share/opencode/auth.json`)
- **Do provide `GITHUB_TOKEN`**: For Loreli's own MCP tools (e.g., GitHub integration), not for LLM access

#### Configuration Files

OpenCode auto-discovers configuration:
- **Global**: `~/.config/opencode/opencode.json`
- **Project**: `./opencode.json` (traverses up to git root)
- **Auth**: `~/.local/share/opencode/auth.json`

#### MCP Server Discovery

**Critical Discovery**: OpenCode does NOT auto-discover `.mcp.json` files. It only reads MCP servers from its own `opencode.json` config file under the `mcp` key.

**OpenCode MCP Config Format**:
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
        "GITHUB_TOKEN": "{env:GITHUB_TOKEN}"
      },
      "enabled": true
    }
  }
}
```

**Key Differences from Claude/Cursor**:
- OpenCode uses `"command": ["npx", "loreli", "mcp"]` (array), not `"command": "npx"` + `"args": ["loreli", "mcp"]`
- OpenCode uses `"environment"` key, not `"env"`
- OpenCode supports `{env:VAR_NAME}` interpolation for environment variables
- OpenCode does not support `envFile` (Cursor) or `${VAR}` interpolation (Claude)

**Loreli Integration**:
- **Scaffolding IS needed**: Must create `opencode.json` with Loreli MCP entry
- **Merge with existing config**: If `opencode.json` exists, merge Loreli MCP server into existing `mcp` section
- **Use `{env:GITHUB_TOKEN}` for token**: OpenCode will resolve from environment at runtime

### Architecture Analysis

#### Backend Registry Integration

Loreli's `BackendRegistry` (packages/agent/src/backends/index.js) maintains:
1. **BUILTIN_BACKENDS**: Map of backend name → class
2. **providers()**: Returns array of provider names from all backends
3. **forProvider()**: Returns backend instance for a given provider (native first, multi-provider fallback)

**Integration steps**:
1. Add `opencode: OpencodeBackend` to `BUILTIN_BACKENDS` map
2. Update `providers()` to call `OpencodeBackend.detectProviders()` and include in aggregated list
3. **No changes to `forProvider()`**: Existing logic already handles preference (native Claude/Codex first, multi-provider OpenCode/Cursor fallback)

#### Identity System Integration

Loreli's identity system (packages/identity/src/index.js) assigns yin/yang roles for adversarial review:
- **Yin side**: `claude`, `opencode-anthropic`, `cursor-anthropic`, `opencode-google`
- **Yang side**: `codex`, `opencode-openai`, `cursor-openai`

**Mapping**:
```javascript
// packages/identity/src/index.js
const sides = {
  claude: 'yin',
  codex: 'yang',
  cursor: null, // multi-provider, determined by virtual provider
  'cursor-anthropic': 'yin',
  'cursor-openai': 'yang',
  'cursor-google': 'yin',
  opencode: null, // multi-provider, determined by virtual provider
  'opencode-anthropic': 'yin',
  'opencode-openai': 'yang',
  'opencode-google': 'yin'
};

const opposites = {
  claude: 'codex',
  codex: 'claude',
  'opencode-anthropic': 'opencode-openai',
  'opencode-openai': 'opencode-anthropic',
  'opencode-google': 'opencode-openai',
  'cursor-anthropic': 'cursor-openai',
  'cursor-openai': 'cursor-anthropic',
  'cursor-google': 'cursor-openai'
};
```

#### Model Defaults Configuration

Loreli's config system (packages/config/src/defaults.js) defines model tiers:
- **fast**: Low-latency models for quick tasks
- **balanced**: General-purpose models
- **powerful**: High-capability models for complex tasks

**OpenCode additions**:
```javascript
// packages/config/src/defaults.js
models: {
  anthropic: {
    fast: 'claude-3-5-haiku-20241022',
    balanced: 'claude-sonnet-4-5',
    powerful: 'claude-opus-4-5'
  },
  openai: {
    fast: 'gpt-5-mini',
    balanced: 'gpt-5.1-codex',
    powerful: 'gpt-5.2-codex'
  },
  google: {
    fast: 'gemini-2.0-flash-exp',
    balanced: 'gemini-2.0-pro-exp',
    powerful: 'gemini-2.5-pro-exp'
  },
  opencode: {
    anthropic: {
      fast: 'claude-3-5-haiku-20241022',
      balanced: 'claude-sonnet-4-5',
      powerful: 'claude-opus-4-5'
    },
    openai: {
      fast: 'gpt-5-mini',
      balanced: 'gpt-5.1-codex',
      powerful: 'gpt-5.2-codex'
    },
    google: {
      fast: 'gemini-2.0-flash-exp',
      balanced: 'gemini-2.0-pro-exp',
      powerful: 'gemini-2.5-pro-exp'
    }
  }
}
```

**Lookup logic**: When resolving model for `opencode-anthropic`, check `config.models.opencode.anthropic[tier]` first, fallback to `config.models.anthropic[tier]`.

---

## Detailed Design

### OpencodeBackend Class

**File**: `packages/agent/src/backends/opencode.js`

#### Class Structure

```javascript
import CliAgent from './cli.js';

/**
 * Backend for the OpenCode CLI agent.
 * 
 * OpenCode is a multi-provider backend that dynamically detects available
 * providers based on user authentication state. Users authenticate via
 * `opencode auth login` (GitHub Copilot, direct API keys, or OpenCode Zen).
 * 
 * Virtual providers:
 * - opencode-anthropic: Yin side, uses Anthropic models
 * - opencode-openai: Yang side, uses OpenAI models
 * - opencode-google: Yin side, uses Google models
 * 
 * @extends CliAgent
 */
export default class OpencodeBackend extends CliAgent {
  /**
   * Create OpenCode backend instance.
   * 
   * @param {Object} options - Backend options
   * @param {string} options.name - Backend name (e.g. 'opencode-anthropic')
   * @param {Object} options.workspace - Workspace instance
   * @param {Object} options.config - Configuration object
   * @param {Object} options.log - Logger instance
   */
  constructor(options) {
    super(options);
    
    // Extract virtual provider from backend name
    // 'opencode-anthropic' → 'anthropic'
    // 'opencode-openai' → 'openai'
    // 'opencode' → null (will use default)
    this.virtualProvider = this.name.startsWith('opencode-')
      ? this.name.slice('opencode-'.length)
      : null;
  }

  /**
   * Detect available providers based on user authentication.
   * 
   * Spawns `opencode models` and parses output to determine which providers
   * the user has access to. Returns array of canonical provider names.
   * 
   * @returns {Promise<string[]>} Array of provider names (e.g. ['anthropic', 'openai'])
   */
  static async detectProviders() {
    // Implementation details below
  }

  /**
   * Scaffold OpenCode workspace.
   * 
   * Creates/updates opencode.json with Loreli MCP server entry.
   * OpenCode only reads MCP configs from opencode.json, not .mcp.json.
   * 
   * @returns {Promise<void>}
   */
  async scaffold() {
    // Implementation details below
  }
  
  /**
   * Return scaffold descriptor for OpenCode workspaces.
   * 
   * OpenCode uses its own config format under the `mcp` key in opencode.json.
   * Unlike Claude/Cursor, it does not auto-discover .mcp.json files.
   * 
   * @param {object} [context] - Agent context for env/token injection.
   * @returns {object} Scaffold descriptor.
   */
  static scaffold(context) {
    // Implementation details below
  }

  /**
   * Check if OpenCode TUI is ready for input.
   * 
   * Detects ASCII art banner and input prompt ("> ") in pane output.
   * 
   * @returns {Promise<boolean>}
   */
  async ready() {
    // Implementation details below
  }

  /**
   * Send prompt to OpenCode TUI.
   * 
   * @param {string} text - Prompt text to send
   * @returns {Promise<void>}
   */
  async prompt(text) {
    await this.tmux.sendKeys(this.paneId, text);
  }

  /**
   * Extract session ID from OpenCode output.
   * 
   * Looks for "Session ID: <id>" in pane output and returns the ID.
   * Used for session continuity across invocations.
   * 
   * @returns {Promise<string|null>} Session ID or null if not found
   */
  async extractSessionId() {
    // Implementation details below
  }

  /**
   * Build command arguments for spawning OpenCode process.
   * 
   * @returns {string[]} Array of command arguments
   */
  buildCommand() {
    // Implementation details below
  }

  /**
   * Get environment variables for OpenCode process.
   * 
   * @returns {Object} Environment variable map
   */
  getEnvironment() {
    // Implementation details below
  }
}
```

#### Method Implementations

##### `detectProviders()`

**Purpose**: Spawn `opencode models`, parse output, return array of canonical provider names.

**Algorithm**:
1. Spawn `opencode models` subprocess
2. Collect stdout until process exits
3. Split output by newlines
4. For each line:
   - Extract provider prefix (text before first `/`)
   - Map to canonical name:
     - `anthropic` or `github-copilot` (if model contains `claude`) → `anthropic`
     - `openai` or `github-copilot` (if model contains `gpt`) → `openai`
     - `google` or any model containing `gemini` → `google`
     - `opencode` → `opencode`
     - `github-models` → `github`
5. Return unique array of canonical names

**Implementation**:
```javascript
static async detectProviders() {
  return new Promise((resolve, reject) => {
    const spawn = require('node:child_process').spawn;
    const proc = spawn('opencode', ['models'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`opencode models exited with code ${code}: ${stderr}`));
        return;
      }

      const providers = new Set();
      const lines = stdout.split('\n').filter(line => line.trim());

      for (const line of lines) {
        const match = line.match(/^([^/]+)\//);
        if (!match) continue;

        const prefix = match[1];
        const model = line.toLowerCase();

        // Map prefix to canonical provider
        if (prefix === 'anthropic' || (prefix === 'github-copilot' && model.includes('claude'))) {
          providers.add('anthropic');
        } else if (prefix === 'openai' || (prefix === 'github-copilot' && model.includes('gpt'))) {
          providers.add('openai');
        } else if (prefix === 'google' || model.includes('gemini')) {
          providers.add('google');
        } else if (prefix === 'opencode') {
          providers.add('opencode');
        } else if (prefix === 'github-models') {
          providers.add('github');
        }
      }

      resolve(Array.from(providers));
    });

    proc.on('error', (err) => {
      reject(new Error(`Failed to spawn opencode models: ${err.message}`));
    });
  });
}
```

**Error handling**:
- **opencode not installed**: Reject with clear error message
- **No models available**: Return empty array (user not authenticated)
- **Timeout**: Reject after 10 seconds

##### `scaffold()`

**Purpose**: Create or update `opencode.json` with Loreli MCP server entry.

**Algorithm**:
1. Check if `opencode.json` exists in workspace root
2. If exists, parse JSON and merge Loreli MCP entry into `mcp` section
3. If not exists, create new config with Loreli MCP entry
4. Write updated config back to disk

**Implementation**:
```javascript
async scaffold() {
  const configPath = join(this.workspace.root, 'opencode.json');
  
  // Build Loreli MCP entry
  const mcpEntry = {
    type: 'local',
    command: ['npx', 'loreli', 'mcp'],
    enabled: true
  };
  
  // Add environment variables if context exists
  if (this.context) {
    mcpEntry.environment = {
      LORELI_SESSION: this.context.session,
      LORELI_AGENT: this.context.agent,
      LORELI_REPO: this.context.repo
    };
    
    if (this.context.home) {
      mcpEntry.environment.LORELI_HOME = this.context.home;
    }
    
    // Use {env:GITHUB_TOKEN} interpolation
    mcpEntry.environment.GITHUB_TOKEN = '{env:GITHUB_TOKEN}';
  }
  
  // Read existing config or create new one
  let config = {};
  try {
    const existing = await readFile(configPath, 'utf8');
    config = JSON.parse(existing);
  } catch (err) {
    // File doesn't exist or is invalid, start fresh
    this.log.info('Creating new opencode.json');
  }
  
  // Merge Loreli MCP entry
  if (!config.mcp) config.mcp = {};
  config.mcp.loreli = mcpEntry;
  
  // Write back to disk
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n');
  this.log.info('Scaffolded opencode.json with Loreli MCP server');
}
```

**Static scaffold() method**:

The static `scaffold()` method returns a descriptor that follows the same pattern as Claude/Cursor backends:

```javascript
static scaffold(context) {
  const mcpEntry = {
    type: 'local',
    command: ['npx', 'loreli', 'mcp'],
    enabled: true
  };
  
  if (context) {
    mcpEntry.environment = {
      LORELI_SESSION: context.session,
      LORELI_AGENT: context.agent,
      LORELI_REPO: context.repo
    };
    
    if (context.home) {
      mcpEntry.environment.LORELI_HOME = context.home;
    }
    
    mcpEntry.environment.GITHUB_TOKEN = '{env:GITHUB_TOKEN}';
  }
  
  const config = {
    mcp: {
      loreli: mcpEntry
    }
  };
  
  return {
    configs: [
      {
        path: 'opencode.json',
        content: JSON.stringify(config, null, 2) + '\n',
        marker: 'loreli',
        format: 'json',
        merge: true  // Signal to workspace.prepare() to merge into existing file
      }
    ],
    hooks: [],
    files: []
  };
}
```

**Notes**:
- Uses `merge: true` flag to indicate config should be merged, not overwritten
- OpenCode uses `{env:GITHUB_TOKEN}` syntax for environment variable interpolation
- No hooks needed (OpenCode doesn't have pre-tool hooks like Claude/Cursor)

**Workspace Integration**:

The `merge: true` flag requires support in `loreli/workspace` package's `prepare()` function. The current implementation overwrites config files entirely. To support OpenCode:

1. Check if config descriptor has `merge: true` flag
2. If true, read existing file (if it exists), parse JSON, and deep-merge the new content into existing structure
3. Preserve existing keys that aren't being updated (e.g., other MCP servers, OpenCode settings)
4. Write merged result back to disk

This change will be made in `packages/workspace/src/index.js` as part of the OpenCode integration work. The merge logic should:
- Use recursive object merging (not shallow spread)
- Preserve arrays and nested objects from existing config
- Only overwrite the specific `mcp.loreli` entry being scaffolded

Alternative approach: If workspace changes are too invasive, the instance `scaffold()` method can handle merging directly (as shown in implementation above), and the static method can omit the `merge: true` flag. This keeps workspace.prepare() unchanged.

##### `ready()`

**Purpose**: Detect when OpenCode TUI is ready for input.

**Algorithm**:
1. Capture pane output using `tmux capture-pane -t <paneId> -p -J`
2. Check for ASCII art banner containing "OpenCode"
3. Check for input prompt: `> ` (regex: `/>\s*$/m`)
4. Return true if both detected

**Implementation**:
```javascript
async ready() {
  const output = await this.tmux.capturePane(this.paneId);
  
  // Check for ASCII art banner
  const hasBanner = /OpenCode/i.test(output);
  
  // Check for input prompt ("> " at end of line)
  const hasPrompt = />\s*$/m.test(output);
  
  return hasBanner && hasPrompt;
}
```

**Timeout**: Use 30 seconds (standard for CLI backends).

##### `prompt()`

**Purpose**: Send prompt text to OpenCode TUI.

**Implementation**:
```javascript
async prompt(text) {
  await this.tmux.sendKeys(this.paneId, text);
}
```

##### `extractSessionId()`

**Purpose**: Extract session ID from OpenCode output for continuity.

**Algorithm**:
1. Capture pane output
2. Search for pattern: `Session ID: <id>`
3. Return ID or null

**Implementation**:
```javascript
async extractSessionId() {
  const output = await this.tmux.capturePane(this.paneId);
  const match = output.match(/Session ID:\s*([a-zA-Z0-9-]+)/);
  return match?.[1] ?? null;
}
```

##### `buildCommand()`

**Purpose**: Construct command arguments for spawning OpenCode process.

**Algorithm**:
1. Start with base: `['opencode']`
2. Add project path if specified
3. Add `--model` flag with resolved model name
4. Add `--session` flag if session ID exists
5. Add `--agent` flag if specified in config

**Implementation**:
```javascript
buildCommand() {
  const args = ['opencode'];
  
  // Add project path
  if (this.workspace?.root) {
    args.push(this.workspace.root);
  }
  
  // Resolve model name
  const model = this.resolveModel();
  args.push('--model', model);
  
  // Add session ID if exists
  if (this.sessionId) {
    args.push('--session', this.sessionId);
  }
  
  // Add agent name if specified
  const agentName = this.config.get('opencode.agent');
  if (agentName) {
    args.push('--agent', agentName);
  }
  
  return args;
}

/**
 * Resolve model name for OpenCode command.
 * 
 * Uses tier from config (fast/balanced/powerful) and virtual provider
 * to look up model name.
 * 
 * @returns {string} Model name in provider/model format
 */
resolveModel() {
  const tier = this.config.get('agent.model.tier') ?? 'balanced';
  
  // Look up model in config
  let modelName;
  if (this.virtualProvider) {
    // Check opencode-specific config first
    modelName = this.config.get(`models.opencode.${this.virtualProvider}.${tier}`);
    
    // Fallback to provider config
    if (!modelName) {
      modelName = this.config.get(`models.${this.virtualProvider}.${tier}`);
    }
  } else {
    // No virtual provider, use default (anthropic)
    modelName = this.config.get(`models.opencode.anthropic.${tier}`)
      ?? this.config.get(`models.anthropic.${tier}`);
  }
  
  if (!modelName) {
    throw new Error(`No model found for provider=${this.virtualProvider} tier=${tier}`);
  }
  
  // Format as provider/model
  const provider = this.virtualProvider ?? 'anthropic';
  return `${provider}/${modelName}`;
}
```

##### `getEnvironment()`

**Purpose**: Build environment variables for OpenCode process.

**Algorithm**:
1. Start with process.env (inherit parent environment)
2. Add `GITHUB_TOKEN` if available (for Loreli's MCP tools)
3. Add `TERM=xterm-256color` for proper TUI rendering
4. **Do NOT add provider API keys** (OpenCode manages authentication)

**Implementation**:
```javascript
getEnvironment() {
  const env = { ...process.env };
  
  // Add GitHub token for Loreli's MCP tools (not for LLM access)
  const githubToken = this.config.get('github.token');
  if (githubToken) {
    env.GITHUB_TOKEN = githubToken;
  }
  
  // Ensure proper terminal emulation
  env.TERM = 'xterm-256color';
  
  return env;
}
```

### Backend Registry Changes

**File**: `packages/agent/src/backends/index.js`

#### Add OpenCode to BUILTIN_BACKENDS

```javascript
import ClaudeBackend from './claude.js';
import CodexBackend from './codex.js';
import CursorBackend from './cursor.js';
import OpencodeBackend from './opencode.js';

const BUILTIN_BACKENDS = {
  claude: ClaudeBackend,
  codex: CodexBackend,
  cursor: CursorBackend,
  opencode: OpencodeBackend
};
```

#### Update providers() Method

```javascript
async providers() {
  const all = new Set();
  
  // Native backends
  if (await ClaudeBackend.isInstalled()) all.add('claude');
  if (await CodexBackend.isInstalled()) all.add('codex');
  
  // Multi-provider backends
  if (await CursorBackend.isInstalled()) {
    const cursorProviders = await CursorBackend.detectProviders();
    for (const provider of cursorProviders) {
      all.add(`cursor-${provider}`);
    }
  }
  
  if (await OpencodeBackend.isInstalled()) {
    const opencodeProviders = await OpencodeBackend.detectProviders();
    for (const provider of opencodeProviders) {
      all.add(`opencode-${provider}`);
    }
  }
  
  return Array.from(all);
}
```

#### No Changes to forProvider()

Existing logic already handles preference:
1. Check if provider is native backend (e.g., `claude`, `codex`)
2. Return native backend if available
3. Fallback to multi-provider backends (Cursor, OpenCode)

**Example**:
- User requests `anthropic` provider
- `forProvider('anthropic')` checks if `claude` backend is available
- If yes, returns `ClaudeBackend`
- If no, checks `cursor-anthropic` and `opencode-anthropic`
- Returns first available multi-provider backend

### Identity System Changes

**File**: `packages/identity/src/index.js`

#### Add OpenCode to sides Map

```javascript
const sides = {
  claude: 'yin',
  codex: 'yang',
  cursor: null,
  'cursor-anthropic': 'yin',
  'cursor-openai': 'yang',
  'cursor-google': 'yin',
  opencode: null,
  'opencode-anthropic': 'yin',
  'opencode-openai': 'yang',
  'opencode-google': 'yin'
};
```

#### Add OpenCode to opposites Map

```javascript
const opposites = {
  claude: 'codex',
  codex: 'claude',
  'cursor-anthropic': 'cursor-openai',
  'cursor-openai': 'cursor-anthropic',
  'cursor-google': 'cursor-openai',
  'opencode-anthropic': 'opencode-openai',
  'opencode-openai': 'opencode-anthropic',
  'opencode-google': 'opencode-openai'
};
```

### Model Defaults Configuration

**File**: `packages/config/src/defaults.js`

#### Add OpenCode Section

```javascript
export default {
  // ... existing config
  
  models: {
    anthropic: {
      fast: 'claude-3-5-haiku-20241022',
      balanced: 'claude-sonnet-4-5',
      powerful: 'claude-opus-4-5'
    },
    openai: {
      fast: 'gpt-5-mini',
      balanced: 'gpt-5.1-codex',
      powerful: 'gpt-5.2-codex'
    },
    google: {
      fast: 'gemini-2.0-flash-exp',
      balanced: 'gemini-2.0-pro-exp',
      powerful: 'gemini-2.5-pro-exp'
    },
    opencode: {
      anthropic: {
        fast: 'claude-3-5-haiku-20241022',
        balanced: 'claude-sonnet-4-5',
        powerful: 'claude-opus-4-5'
      },
      openai: {
        fast: 'gpt-5-mini',
        balanced: 'gpt-5.1-codex',
        powerful: 'gpt-5.2-codex'
      },
      google: {
        fast: 'gemini-2.0-flash-exp',
        balanced: 'gemini-2.0-pro-exp',
        powerful: 'gemini-2.5-pro-exp'
      }
    }
  }
};
```

### Environment Variable Prefix

**File**: `packages/agent/src/models.js`

#### Add opencode to PREFIXES

```javascript
const PREFIXES = ['anthropic', 'openai', 'google', 'cursor', 'opencode'];
```

This enables environment variable model overrides:
- `OPENCODE_ANTHROPIC_FAST_MODEL`
- `OPENCODE_OPENAI_BALANCED_MODEL`
- `OPENCODE_GOOGLE_POWERFUL_MODEL`

### Workspace Changes (Optional)

**File**: `packages/workspace/src/index.js`

**Decision Point**: The OpenCode backend can handle config merging in two ways:

1. **Self-contained approach (Recommended)**: Backend's instance `scaffold()` method handles all merging logic directly. No changes to workspace package needed.

2. **Centralized approach**: Add `merge` flag support to `workspace.prepare()` for reusable config merging across all backends.

**Recommendation**: Use self-contained approach initially. The instance `scaffold()` method already implements the merge logic (shown above). This keeps changes isolated to the OpenCode backend and avoids touching the workspace package's critical path.

If future backends need similar merging (e.g., other tools that use unified config files), extract the merge logic into a workspace helper function at that time.

---

## Implementation Plan

### Phase 1: Core Backend Implementation (Days 1-2)

#### Day 1: Create OpencodeBackend Class
1. Create `packages/agent/src/backends/opencode.js`
2. Implement constructor with virtual provider extraction
3. Implement `detectProviders()` with subprocess spawning and parsing
4. Implement `scaffold()` static method to return descriptor with `opencode.json` config
5. Implement instance `scaffold()` method to create/update `opencode.json` with Loreli MCP entry
6. Write unit tests for provider detection and scaffolding logic

**Deliverables**:
- `packages/agent/src/backends/opencode.js` (~400 lines, includes scaffolding)
- `packages/agent/test/backends/opencode.test.js` (unit tests)

**Verification**:
```bash
# Test provider detection
node -e "
const OpencodeBackend = require('./packages/agent/src/backends/opencode.js');
OpencodeBackend.detectProviders().then(console.log);
"
```

#### Day 2: Implement Process Management
1. Implement `ready()` with banner and prompt detection
2. Implement `prompt()` with tmux integration
3. Implement `extractSessionId()` with regex parsing
4. Implement `buildCommand()` with model resolution
5. Implement `getEnvironment()` with token injection

**Deliverables**:
- Complete `OpencodeBackend` class
- Integration tests for process lifecycle

**Verification**:
```bash
# Test manual spawn
opencode /path/to/project --model anthropic/claude-sonnet-4-5

# Verify readiness detection in tmux pane
tmux capture-pane -t <pane> -p | grep ">"
```

### Phase 2: Registry & Identity Integration (Day 3)

#### Day 3: Wire Up Systems
1. Add `opencode: OpencodeBackend` to `BUILTIN_BACKENDS`
2. Update `providers()` method to call `OpencodeBackend.detectProviders()`
3. Add `opencode-*` entries to `sides` and `opposites` maps
4. Add `opencode` section to `models` config defaults
5. Add `opencode` to `PREFIXES` constant

**Deliverables**:
- Updated `packages/agent/src/backends/index.js`
- Updated `packages/identity/src/index.js`
- Updated `packages/config/src/defaults.js`
- Updated `packages/agent/src/models.js`

**Verification**:
```bash
# Test provider enumeration
node -e "
const { BackendRegistry } = require('./packages/agent/src/backends/index.js');
const registry = new BackendRegistry();
registry.providers().then(console.log);
"

# Test identity resolution
node -e "
const { side, opposite } = require('./packages/identity/src/index.js');
console.log('opencode-anthropic side:', side('opencode-anthropic'));
console.log('opencode-anthropic opposite:', opposite('opencode-anthropic'));
"
```

### Phase 3: Testing & Validation (Days 4-5)

#### Day 4: Integration Testing
1. Test agent spawning with `opencode-anthropic` provider
2. Test readiness detection with real OpenCode TUI
3. Test prompt sending and response capture
4. Test session ID extraction and continuity
5. Test yin/yang pairing with orchestrator

**Deliverables**:
- `packages/agent/test/backends/opencode.integration.test.js`
- Test fixtures in `packages/agent/test/fixtures/opencode/`

**Verification**:
```bash
# Spawn opencode-anthropic agent
AGENT_BACKEND=opencode-anthropic loreli start /path/to/project

# Verify tmux session created
tmux list-sessions | grep loreli

# Verify pane is running OpenCode
tmux list-panes -a -F '#{pane_current_command}' | grep opencode
```

#### Day 5: End-to-End Testing
1. Test multi-provider orchestration (yin/yang with OpenCode agents)
2. Test fallback behavior (OpenCode used when Claude/Codex unavailable)
3. Test model tier resolution (fast/balanced/powerful)
4. Test environment variable overrides
5. Update documentation

**Deliverables**:
- `packages/agent/README.md` (add OpenCode section)
- `docs/pdr/PDR-012-opencode-backend.md` (update status to "Implemented")

**Verification**:
```bash
# Test yin/yang orchestration
loreli orchestrate /path/to/project --yin opencode-anthropic --yang opencode-openai

# Test model tier override
OPENCODE_ANTHROPIC_BALANCED_MODEL=claude-opus-4-5 loreli start /path/to/project

# Test fallback (uninstall Claude, verify OpenCode used)
which claude # (should fail)
loreli start /path/to/project --provider anthropic # (should use opencode-anthropic)
```

---

## Testing Strategy

### Unit Tests

**File**: `packages/agent/test/backends/opencode.test.js`

#### Test Cases
1. **Constructor**
   - Extracts virtual provider from backend name
   - Handles `opencode` without suffix (null virtual provider)
   - Handles `opencode-anthropic`, `opencode-openai`, `opencode-google`

2. **detectProviders()**
   - Spawns `opencode models` subprocess
   - Parses output and maps to canonical provider names
   - Handles `anthropic/*`, `openai/*`, `google/*` prefixes
   - Handles `github-copilot/claude-*` and `github-copilot/gpt-*`
   - Handles `*gemini*` models
   - Returns unique array
   - Handles empty output (no authentication)
   - Handles command not found error

3. **scaffold() - static method**
   - Returns descriptor with `opencode.json` config entry
   - Config includes `mcp.loreli` entry with `type: "local"`
   - Uses `command` array format (not `command` + `args`)
   - Uses `environment` key (not `env`)
   - Includes context env vars (LORELI_SESSION, LORELI_AGENT, LORELI_REPO)
   - Uses `{env:GITHUB_TOKEN}` interpolation syntax
   - Sets `merge: true` flag for config merging

4. **scaffold() - instance method**
   - Creates `opencode.json` if it doesn't exist
   - Merges Loreli MCP entry into existing `opencode.json`
   - Preserves existing MCP servers when merging
   - Writes valid JSON with proper formatting
   - Logs scaffolding actions

5. **ready()**
   - Detects ASCII art banner
   - Detects input prompt (`> `)
   - Returns false if banner missing
   - Returns false if prompt missing
   - Returns true when both present

5. **extractSessionId()**
   - Extracts session ID from output
   - Returns null if not found
   - Handles multiple session ID occurrences (returns first)

6. **buildCommand()**
   - Includes project path
   - Includes `--model provider/model`
   - Includes `--session <id>` if session exists
   - Includes `--agent <name>` if configured
   - Resolves model using tier and virtual provider

7. **resolveModel()**
   - Looks up model in `config.models.opencode.{provider}.{tier}`
   - Falls back to `config.models.{provider}.{tier}`
   - Uses `anthropic` as default provider
   - Throws error if model not found

8. **getEnvironment()**
   - Inherits `process.env`
   - Adds `GITHUB_TOKEN` if configured
   - Sets `TERM=xterm-256color`
   - Does not add provider API keys

### Integration Tests

**File**: `packages/agent/test/backends/opencode.integration.test.js`

#### Test Cases
1. **Process Spawning**
   - Spawns OpenCode TUI in tmux pane
   - Pane is alive and running `opencode` command
   - Working directory is set correctly

2. **Readiness Detection**
   - Waits for ASCII art banner
   - Waits for input prompt
   - Times out after 30 seconds if not ready

3. **Prompt Sending**
   - Sends text to pane
   - Text appears in pane output
   - Handles multiline prompts

4. **Session Continuity**
   - Extracts session ID from first invocation
   - Passes `--session <id>` to second invocation
   - Second invocation resumes same conversation

5. **Yin/Yang Pairing**
   - Spawns `opencode-anthropic` (yin) and `opencode-openai` (yang)
   - Both agents are in separate panes
   - Orchestrator routes prompts to correct agent

6. **Fallback Behavior**
   - Registry returns `opencode-anthropic` when `claude` unavailable
   - Registry returns `opencode-openai` when `codex` unavailable

### Manual Testing

#### Prerequisites
1. Install OpenCode: `npm install -g @opencode/cli`
2. Authenticate: `opencode auth login` (GitHub Copilot or API keys)
3. Verify models available: `opencode models`

#### Test Scenarios
1. **Spawn OpenCode Agent**
   ```bash
   loreli start /path/to/project --backend opencode-anthropic --model balanced
   ```
   - Verify tmux session created
   - Verify OpenCode TUI appears with banner
   - Verify input prompt (`> `) appears
   - Send prompt and verify response

2. **Multi-Provider Orchestration**
   ```bash
   loreli orchestrate /path/to/project --yin opencode-anthropic --yang opencode-openai
   ```
   - Verify two panes created
   - Verify yin agent uses Anthropic model
   - Verify yang agent uses OpenAI model
   - Send prompt and verify adversarial review

3. **Model Tier Override**
   ```bash
   OPENCODE_ANTHROPIC_POWERFUL_MODEL=claude-opus-4-5 loreli start /path/to/project --backend opencode-anthropic --model powerful
   ```
   - Verify command includes `--model anthropic/claude-opus-4-5`

4. **Fallback Behavior**
   ```bash
   # Uninstall Claude
   npm uninstall -g @anthropic-ai/claude-cli

   # Request Anthropic provider (should fallback to OpenCode)
   loreli start /path/to/project --provider anthropic
   ```
   - Verify `opencode-anthropic` backend is used
   - Verify OpenCode TUI appears

5. **Session Continuity**
   ```bash
   # First invocation
   loreli start /path/to/project --backend opencode-anthropic
   # Send prompt, note session ID in output

   # Second invocation (same project)
   loreli start /path/to/project --backend opencode-anthropic
   ```
   - Verify `--session <id>` flag is passed
   - Verify conversation context is preserved

---

## Rollout Plan

### Phase 1: Internal Alpha (Week 1)
- Merge OpenCode backend to `main` branch
- Deploy to internal Loreli instances
- Test with Loreli core team (3-5 developers)
- Collect feedback on authentication UX and provider detection

### Phase 2: Beta Release (Week 2-3)
- Announce OpenCode support in changelog
- Update documentation with setup guide
- Monitor GitHub issues for installation/auth problems
- Iterate on error messages and logging

### Phase 3: General Availability (Week 4)
- Mark OpenCode backend as stable
- Add to "Supported Backends" docs
- Write blog post announcing multi-provider OpenCode support

---

## Risks & Mitigations

### Risk 1: OpenCode CLI Breaking Changes
**Impact**: High  
**Likelihood**: Medium  
**Mitigation**:
- Pin to specific OpenCode version in docs
- Add version detection in `detectProviders()` to warn on incompatible versions
- Subscribe to OpenCode releases to track breaking changes

### Risk 2: Provider Detection Inaccuracy
**Impact**: Medium  
**Likelihood**: Low  
**Mitigation**:
- Comprehensive regex testing for model name formats
- Fallback to manual provider specification via config
- Log detected providers at startup for debugging

### Risk 3: Authentication Confusion
**Impact**: High  
**Likelihood**: Medium  
**Mitigation**:
- Clear error messages when `opencode models` returns empty
- Documentation emphasizes user responsibility for `opencode auth login`
- Troubleshooting guide for common auth issues

### Risk 4: Readiness Detection False Positives
**Impact**: Medium  
**Likelihood**: Low  
**Mitigation**:
- Require both banner and prompt for readiness
- Add timeout with clear error message
- Log pane output when readiness detection fails

### Risk 5: Session ID Extraction Failures
**Impact**: Low  
**Likelihood**: Low  
**Mitigation**:
- Session continuity is optional (graceful degradation)
- Log warning if session ID not found but continue
- Fallback to fresh session if extraction fails

---

## Success Criteria

### Functional Requirements
- ✅ OpenCode spawns in tmux pane with correct model
- ✅ Readiness detection works within 30 seconds
- ✅ Prompts sent to OpenCode TUI appear correctly
- ✅ Session IDs extracted and used for continuity
- ✅ Provider detection returns accurate list based on auth state
- ✅ Yin/yang pairing works with `opencode-anthropic` and `opencode-openai`
- ✅ Model tier resolution respects config hierarchy
- ✅ Environment variable overrides work

### Non-Functional Requirements
- ✅ Zero breaking changes to existing backends
- ✅ Unit test coverage ≥90%
- ✅ Integration tests pass on CI
- ✅ Documentation complete and accurate
- ✅ Error messages are actionable

### User Acceptance
- ✅ Core team can spawn OpenCode agents without issues
- ✅ Provider detection works across different auth methods (Copilot, API keys, Zen)
- ✅ Fallback behavior is transparent and predictable

---

## Open Questions

### Resolved

1. **How does OpenCode handle authentication?**
   - **Answer**: Users authenticate via `opencode auth login`. Supports GitHub Copilot OAuth, direct API keys, and OpenCode Zen. Loreli does not handle authentication.

2. **What is the command format for selecting providers?**
   - **Answer**: `--model provider/model` (e.g., `--model anthropic/claude-sonnet-4-5`). No separate `--provider` flag.

3. **How do we detect available providers?**
   - **Answer**: Spawn `opencode models` and parse output. Each line is `provider/model` format.

4. **What are the TUI readiness signals?**
   - **Answer**: ASCII art banner containing "OpenCode" + input prompt `> `.

5. **Does OpenCode require workspace scaffolding?**
   - **Answer**: No. OpenCode auto-discovers config files (`opencode.json`) by traversing up to git root.

6. **How do we handle session continuity?**
   - **Answer**: Extract session ID from output (`Session ID: <id>`) and pass `--session <id>` to subsequent invocations.

7. **What environment variables does OpenCode need?**
   - **Answer**: None for LLM access (authentication handled by OpenCode). Optionally provide `GITHUB_TOKEN` for Loreli's MCP tools.

8. **How do we map OpenCode models to Loreli's tier system?**
   - **Answer**: Add `config.models.opencode.{provider}.{tier}` with fallback to `config.models.{provider}.{tier}`.

### Remaining

None. All questions resolved during research phase.

---

## Alternatives Considered

### Alternative 1: Server Mode Integration
**Description**: Use OpenCode's MCP server mode instead of TUI mode.

**Pros**:
- Structured JSON communication
- No tmux dependency
- Easier response parsing

**Cons**:
- Inconsistent with existing backends (Claude, Codex, Cursor all use TUI)
- Requires different architecture (MCP client instead of CLI agent)
- No visual feedback for users

**Decision**: Rejected. TUI mode provides consistency and better UX.

### Alternative 2: Environment Variable Provider Detection
**Description**: Use environment variables (e.g., `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) to detect providers.

**Pros**:
- No subprocess spawning
- Faster detection

**Cons**:
- Inaccurate (user may have GitHub Copilot auth but no env vars)
- Misses OpenCode Zen models
- Doesn't reflect actual available models

**Decision**: Rejected. `opencode models` is source of truth.

### Alternative 3: Single opencode Backend (No Virtual Providers)
**Description**: Register `opencode` as single backend, select provider dynamically at runtime.

**Pros**:
- Simpler registry logic
- Fewer backend instances

**Cons**:
- Breaks yin/yang pairing (needs provider-specific backends for adversarial review)
- Inconsistent with Cursor's multi-provider model
- Harder to configure per-provider model defaults

**Decision**: Rejected. Virtual providers required for yin/yang workflows.

---

## Documentation Updates

### 1. Agent Package README

**File**: `packages/agent/README.md`

#### Add OpenCode Section

```markdown
## Supported Backends

### OpenCode

[OpenCode](https://opencode.ai) is a multi-provider CLI tool that provides unified access to models from Anthropic, OpenAI, Google, and more.

#### Installation

```bash
npm install -g @opencode/cli
```

#### Authentication

OpenCode supports multiple authentication methods:

1. **GitHub Copilot** (recommended):
   ```bash
   opencode auth login
   ```
   Follow the GitHub OAuth flow. Requires active Copilot subscription.

2. **Direct API Keys**:
   Add keys to `~/.local/share/opencode/auth.json`:
   ```json
   {
     "anthropic": "sk-ant-...",
     "openai": "sk-...",
     "google": "..."
   }
   ```

3. **OpenCode Zen**:
   Subscribe at [opencode.ai](https://opencode.ai) and authenticate via OAuth.

#### Provider Detection

Loreli automatically detects available providers by running `opencode models`:

```bash
loreli providers
# Output:
# - opencode-anthropic
# - opencode-openai
# - opencode-google
```

Available providers depend on your authentication state.

#### Usage

```bash
# Spawn OpenCode agent with Anthropic models
loreli start /path/to/project --backend opencode-anthropic

# Yin/yang orchestration with OpenCode
loreli orchestrate /path/to/project --yin opencode-anthropic --yang opencode-openai

# Override model tier
loreli start /path/to/project --backend opencode-anthropic --model powerful
```

#### Configuration

OpenCode auto-discovers config files:
- **Global**: `~/.config/opencode/opencode.json`
- **Project**: `./opencode.json` (traverses up to git root)

No workspace scaffolding is needed.

#### Model Defaults

Loreli configures OpenCode model tiers in `loreli.yml`:

```yaml
models:
  opencode:
    anthropic:
      fast: claude-3-5-haiku-20241022
      balanced: claude-sonnet-4-5
      powerful: claude-opus-4-5
    openai:
      fast: gpt-5-mini
      balanced: gpt-5.1-codex
      powerful: gpt-5.2-codex
    google:
      fast: gemini-2.0-flash-exp
      balanced: gemini-2.0-pro-exp
      powerful: gemini-2.5-pro-exp
```

Override via environment variables:
```bash
export OPENCODE_ANTHROPIC_BALANCED_MODEL=claude-opus-4-5
```

#### Troubleshooting

**No providers detected**:
```bash
opencode models
# If empty, authenticate: opencode auth login
```

**OpenCode not starting**:
```bash
# Check logs
tail -f ~/.loreli/loreli.log

# Verify OpenCode works standalone
opencode /path/to/project --model anthropic/claude-sonnet-4-5
```

**Session continuity not working**:
- Session IDs are optional (graceful degradation)
- Check pane output for `Session ID: <id>` in logs
```

### 2. PDR Document

**File**: `docs/pdr/PDR-012-opencode-backend.md`

- Update status from "Draft" to "Implemented" after rollout
- Add "Lessons Learned" section after Phase 3

---

## Appendix

### A. OpenCode CLI Reference

#### Commands
```bash
opencode [project] --model provider/model [options]
opencode models
opencode auth login
opencode auth logout
opencode auth status
```

#### Flags
- `--model provider/model`: Required. Model to use (e.g., `anthropic/claude-sonnet-4-5`)
- `--session <id>`: Optional. Resume existing session
- `--agent <name>`: Optional. Select specialized agent (default: general-purpose)
- `--project <path>`: Optional. Working directory (defaults to `cwd`)

#### Output Patterns
- **Readiness**: ASCII art banner + `> ` prompt
- **Session ID**: `Session ID: <id>`
- **Models**: One model per line in `provider/model` format

### B. Provider Mapping Table

| OpenCode Prefix      | Loreli Provider | Example Model                    |
|----------------------|-----------------|----------------------------------|
| `anthropic`          | `anthropic`     | `anthropic/claude-sonnet-4-5`    |
| `openai`             | `openai`        | `openai/gpt-5.1-codex`           |
| `google`             | `google`        | `google/gemini-2.0-flash-exp`    |
| `github-copilot`     | (model-based)   | `github-copilot/claude-sonnet-4.5` → `anthropic` |
| `github-copilot`     | (model-based)   | `github-copilot/gpt-5.1-codex` → `openai` |
| `*gemini*`           | `google`        | Any model containing "gemini"    |
| `opencode`           | `opencode`      | `opencode/big-pickle`            |
| `github-models`      | `github`        | `github-models/meta/llama-3.3-70b-instruct` |

### C. File Changes Summary

#### New Files
1. `packages/agent/src/backends/opencode.js` (~400 lines, includes scaffolding logic)
2. `packages/agent/test/backends/opencode.test.js` (~220 lines, includes scaffold tests)
3. `packages/agent/test/backends/opencode.integration.test.js` (~150 lines)

#### Modified Files
1. `packages/agent/src/backends/index.js` (+15 lines)
2. `packages/identity/src/index.js` (+10 lines)
3. `packages/config/src/defaults.js` (+30 lines)
4. `packages/agent/src/models.js` (+1 line)
5. `packages/agent/README.md` (+100 lines)

**Total**: ~750 lines of implementation code + ~320 lines of tests + ~100 lines of docs = **~1170 lines**

---

## Revision History

| Date       | Version | Author | Changes                          |
|------------|---------|--------|----------------------------------|
| 2026-02-22 | 1.0     | System | Initial draft with research      |
| 2026-02-22 | 2.0     | System | Comprehensive implementation-ready version |
| 2026-02-22 | 2.1     | System | Updated MCP discovery mechanism - OpenCode requires opencode.json scaffolding, not .mcp.json |

---

## Approval

This PDR is ready for implementation. All open questions have been resolved through direct research of OpenCode CLI, documentation, and integration patterns.

**Approved by**: [Pending]  
**Approval date**: [Pending]  
**Implementation start**: [Pending]
