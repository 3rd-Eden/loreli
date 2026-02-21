# loreli/marker

Machine-readable HTML comment markers for GitHub content. Decouples workflow-state detection from human-visible text so themed messages can change freely without breaking parsing logic.

## Why

Loreli embeds metadata in GitHub comments, PR bodies, and discussion posts. Previously, parsing relied on human-visible strings like `"Claimed by"` or `"| Agent |"`, which broke when text was themed or reformatted. This package standardizes a single marker format across all packages.

## Marker Format

```
<!-- loreli:TYPE key="value" key="value" -->
```

Markers are HTML comments — invisible to GitHub readers but reliably parseable. The `loreli:` prefix namespaces them to avoid collisions with other tooling.

## Installation

Already available as a workspace export:

```js
import { mark, has, parse, strip, stripLast, excise } from 'loreli/marker';
```

## API Reference

### `mark(type, data?)`

Produces a marker string.

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `type` | `string` | yes | Marker type (e.g. `'claim'`, `'signature'`, `'agent'`). |
| `data` | `Object<string, string>` | no | Key-value pairs to embed in the marker. |

**Returns:** `string` — an HTML comment marker.

**Throws:** `Error` — if `type` is falsy or empty.

The following example creates a claim marker with an agent identifier, which is the most common pattern used by the action package to tag issue claims:

```js
mark('claim', { agent: 'optimus-0' });
// → '<!-- loreli:claim agent="optimus-0" -->'
```

Type-only markers (no data) are used for structural markers like signatures, where presence is all that matters:

```js
mark('signature');
// → '<!-- loreli:signature -->'
```

### `has(body, type)`

Checks whether a body contains a marker of the given type.

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `body` | `string \| null \| undefined` | yes | GitHub comment/PR/discussion body. |
| `type` | `string` | yes | Marker type to look for. |

**Returns:** `boolean` — `true` if the marker type is present.

This is the primary detection function. Use it to branch on workflow state without inspecting visible text. Safe to call on null or empty bodies — always returns `false`:

```js
has(body, 'claim');    // true if body contains a loreli:claim marker
has(null, 'claim');    // false
```

### `parse(body, type)`

Extracts the key-value data from the first marker of the given type.

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `body` | `string \| null \| undefined` | yes | GitHub comment/PR/discussion body. |
| `type` | `string` | yes | Marker type to extract. |

**Returns:** `Object<string, string> | null` — parsed key-value data, or `null` if not found. Returns an empty object `{}` for type-only markers.

Use `parse` when you need the embedded data, not just presence. For example, extracting which agent claimed an issue:

```js
parse(body, 'claim');
// → { agent: 'optimus-0' }

parse(body, 'signature');
// → {} (type-only marker — present but no data)

parse('no markers', 'claim');
// → null
```

### `strip(body, type)`

Removes the first marker of the given type and everything after it, trimming trailing whitespace.

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `body` | `string \| null \| undefined` | yes | GitHub comment/PR/discussion body. |
| `type` | `string` | yes | Marker type to strip from. |

**Returns:** `string | null | undefined` — body with the marker and all trailing content removed. Returns the input unchanged if the marker is not found or the input is null/empty.

This is designed for signature stripping — removing the agent signature block that appears at the end of every stamped comment:

```js
const body = 'Review feedback here\n<!-- loreli:signature -->\n***\n| Agent | Model | ...';
strip(body, 'signature');
// → 'Review feedback here'
```

### `stripLast(body, type)`

Removes the **last** marker of the given type and everything after it, trimming trailing whitespace. Use when multiple markers exist and only the trailing one should be removed (e.g. duplicate signatures at end of body).

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `body` | `string \| null \| undefined` | yes | GitHub comment/PR/discussion body. |
| `type` | `string` | yes | Marker type to strip from. |

**Returns:** `string | null | undefined` — body with the last marker and all trailing content removed. Returns the input unchanged if the marker is not found or the input is null/empty.

```js
const body = '## Content\n<!-- loreli:signature -->\n***\n...\n<!-- loreli:signature -->\n***\n...';
stripLast(body, 'signature');
// → '## Content\n<!-- loreli:signature -->\n***\n...' (one signature remains)
```

### `excise(body, type)`

Removes content between paired markers of the given type. Finds the opening `<!-- loreli:TYPE ... -->` and closing `<!-- loreli:TYPE-end -->`, removes both markers and everything between them, and collapses extra blank lines at the join point.

Unlike `strip()`, which removes a marker and everything after it, `excise()` removes only the delimited section and preserves content on both sides. Designed for trace blocks and other self-contained sections embedded within larger bodies.

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `body` | `string \| null \| undefined` | yes | GitHub comment/PR/discussion body. |
| `type` | `string` | yes | Marker type to excise (matches TYPE and TYPE-end). |

**Returns:** `string | null | undefined` — body with the marker-delimited section removed. Returns input unchanged if start or end marker is missing.

Use `excise` to remove trace blocks from PR bodies before passing content to reviewer prompts or returning it through the `read` MCP tool:

```js
const body = 'Closes #42\n\n<!-- loreli:trace agent="bee-0" -->\n<details>...</details>\n<!-- loreli:trace-end -->\n\nMore content';
excise(body, 'trace');
// → 'Closes #42\nMore content'
```

When the end marker is missing, the body is returned unchanged to avoid accidental content loss:

```js
excise('text<!-- loreli:trace -->orphaned', 'trace');
// → 'text<!-- loreli:trace -->orphaned'
```

## Error Behavior

| Scenario | Function | Behavior |
|----------|----------|----------|
| Falsy/empty `type` | `mark()` | Throws `Error: type is required` |
| Null/undefined/empty `body` | `has()` | Returns `false` |
| Null/undefined/empty `body` | `parse()` | Returns `null` |
| Null/undefined `body` | `strip()` | Returns input unchanged |
| Null/undefined `body` | `excise()` | Returns input unchanged |
| Marker not found | `has()` | Returns `false` |
| Marker not found | `parse()` | Returns `null` |
| Marker not found | `strip()` | Returns body unchanged |
| Start marker not found | `excise()` | Returns body unchanged |
| End marker not found | `excise()` | Returns body unchanged |

## Marker Types in Use

| Type | Emitted By | Consumed By | Purpose |
|------|-----------|-------------|---------|
| `claim` | action `claim()` | action `claimant()` | Issue claim detection |
| `signoff` | review `signoff()` | review tests | Approval detection |
| `release` | action `reassign()` | — | Release tracking (consistency) |
| `gate` | review `gate()` | — | HITL state tracking (consistency) |
| `agent` | hub `_stamp()` | gate tool | Agent comment filtering |
| `signature` | `Identity.signature()` | `Identity.strip()` | Signature block detection/removal |
| `review-event` | hub `_stamp()` | hub review patching | Review event type embedding |
| `parent` | planner `link()` | planner `link()` | Parent tracking issue detection for sub-issue linking |
| `trace` | agent trace `format()` | `excise(body, 'trace')` | Agent reasoning/output block (paired with `trace-end`) |
| `trace-end` | agent trace `format()` | `excise(body, 'trace')` | Closing marker for trace block |
