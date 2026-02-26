# loreli/classify

Prompt-driven LLM classification. Loads a named Mustache template from disk, renders it with the provided content and variables, sends the result through `backends.oneshot()`, and returns the parsed JSON response. The prompt template defines the response shape — classify is generic plumbing.

## Installation

Part of the Loreli monorepo. Import via the package exports map:

```js
import { classify } from 'loreli/classify';
```

## Quick Start

Classification requires a `BackendRegistry` with at least one available LLM backend and a prompt template in `packages/classify/prompts/`:

```js
import { classify } from 'loreli/classify';

const result = await classify('pane-state', paneOutput, {
  backends: backendRegistry
});
// => { category: 'option_dialog', reasoning: 'Trust dialog detected', confidence: 0.9 }
```

The first argument is the template name — it resolves to `prompts/<name>.md` inside the package. The second argument is the text to classify. The template defines what categories exist, what JSON shape to return, and how the LLM should reason about the input.

## How It Works

```text
classify('pane-state', text, opts)
  │
  ├─ Load prompts/pane-state.md
  ├─ Mustache.render(template, { content: text, ...opts.vars })
  ├─ backends.oneshot(rendered, { model, timeout })
  └─ Parse JSON from LLM response → return object
```

1. **Load** — Reads `prompts/<name>.md` from disk.
2. **Render** — Runs Mustache templating. The content is available as `{{{content}}}` (triple-stache, unescaped). Extra variables via `opts.vars` are also available.
3. **Send** — Calls `backends.oneshot()` with the rendered prompt.
4. **Parse** — Extracts the first `{...}` JSON object from the response, handling markdown fences and preamble text.

## Prompt Templates

Templates are Markdown files in `packages/classify/prompts/`. Each template contains the full classification instructions for the LLM, including category definitions and the expected JSON output shape.

### `pane-state.md` — orchestrator stall detection

Used by the orchestrator's monitor loop and rapid-death detector to diagnose agent state. Returns `{category, reasoning, confidence}` with states: `working`, `waiting_for_input`, `option_dialog`, `error_loop`, `idle`, `fatal`, `dead`. The `dead` state identifies agents whose process exited or crashed — the orchestrator uses it in the rapid-death window (first 15s after spawn) to classify *why* an agent died, replacing the old binary alive/dead check with diagnostic context.

### `feedback.md` — knowledge feedback categorization

Used by `loreli/knowledge` to classify review feedback. Returns `{category, reasoning, confidence}` with categories: `naming`, `architecture`, `testing`, `documentation`, `performance`, `security`.

### `blocker.md` — knowledge per-ref blocker detection

Used by `loreli/knowledge` to classify issue/PR references as blockers or informational. Receives `{{{content}}}` (joined discussion text) and `{{refs}}` (formatted ref list). Returns `{blockers: [number], references: [number]}`.

### Writing a new template

Create a new `.md` file in `prompts/`. Use `{{{content}}}` for the text to classify (triple-stache prevents HTML escaping). Use `{{varName}}` for additional variables passed via `opts.vars`. End the template with the expected JSON shape so the LLM knows what to return.

The following example shows how a severity template might look:

```markdown
Classify this error message by severity.

Levels:
- critical: System is down or data loss is occurring
- warning: Something is wrong but the system is functional
- info: Normal operational message

Respond with ONLY a JSON object.
{"level": "<severity>", "reasoning": "<one sentence>"}

{{{content}}}
```

Then call it:

```js
const result = await classify('severity', errorMessage, { backends });
// => { level: 'critical', reasoning: 'Database connection lost' }
```

## API Reference

### `classify(name, content, opts)`

Run a named classification prompt against content via LLM.

**Parameters:**

| Name | Type | Default | Description |
|------|------|---------|-------------|
| `name` | `string` | — | Template name — resolves to `prompts/<name>.md`. |
| `content` | `string` | — | Text to classify — injected as `{{{content}}}`. |
| `opts.backends` | `BackendRegistry` | — | **Required.** Backend registry with `oneshot()` method. |
| `opts.config` | `Config` | `undefined` | Config instance for model/timeout resolution. |
| `opts.model` | `string` | `'fast'` | Model alias override. Falls back to `config.classify.model`, then `'fast'`. |
| `opts.timeout` | `number` | `30000` | Timeout in ms. Falls back to `config.classify.timeout`, then `30000`. |
| `opts.vars` | `object` | `{}` | Extra Mustache variables beyond `content`. |

**Returns:** `Promise<object>` — Parsed JSON from the LLM. Shape is defined by the prompt template, not enforced by classify.

**Throws:**

| Error | Cause |
|-------|-------|
| `classify() requires a backends instance` | `opts.backends` is missing or falsy. |
| `ENOENT` | Template file `prompts/<name>.md` does not exist. |
| LLM error (propagated) | `backends.oneshot()` threw (timeout, network, etc.). |
| `classify: LLM response contains no JSON object` | Response had no `{...}` block. |
| `classify: failed to parse JSON from LLM response` | Found `{...}` but it was not valid JSON. |

## Configuration

The classify package reads configuration from the `classify` section in `loreli.yml`:

```yaml
classify:
  model: fast         # Model alias — resolves via backends
  maxLines: 100       # Lines of pane output to capture (used by orchestrator)
  timeout: 30s        # Timeout for the oneshot CLI call
  maxRetries: 5       # Consecutive failures before safety-net kill
```

## Error Reference

| Error | Cause | Resolution |
|-------|-------|------------|
| `classify() requires a backends instance` | No `backends` option provided. | Pass a `BackendRegistry` instance in `opts.backends`. |
| Template `ENOENT` | Named template does not exist in `prompts/`. | Create the template file or check the name for typos. |
| `LLM response contains no JSON object` | The LLM returned prose without any JSON. | Check the template instructions — they should explicitly ask for JSON-only output. |
| `failed to parse JSON from LLM response` | JSON was found but was malformed. | Usually a transient LLM issue. Retry or use a more capable model. |
