/**
 * Agent trace formatting and token parsing utilities.
 *
 * Produces marker-wrapped `<details>` blocks for embedding agent
 * reasoning, terminal output, and token usage in PR bodies and
 * review comments. Uses the loreli marker system for programmatic
 * detection and stripping.
 *
 * @module loreli/agent/trace
 */

import { mark } from 'loreli/marker';

/**
 * Registry of regex patterns for extracting token usage from CLI output.
 * Each entry has a `name`, a `pattern` regex, and an `extract` function
 * that receives the match and returns `{ input, output }`.
 *
 * New backends or updated CLI versions can be supported by adding
 * entries here without changing the `tokens()` function itself.
 *
 * @type {Array<{name: string, pattern: RegExp, extract: function}>}
 */
const TOKEN_PATTERNS = [
  {
    name: 'codex',
    pattern: /tokens?\s+used\s*\n?\s*(\d[\d,]*)/i,
    extract(m) {
      const total = parseInt(m[1].replaceAll(',', ''), 10);
      return { input: 0, output: total };
    }
  },
  {
    name: 'codex-split',
    pattern: /input[:\s]+(\d[\d,]*)\s*(?:tokens?)?\s*[,|/]\s*output[:\s]+(\d[\d,]*)/i,
    extract(m) {
      return {
        input: parseInt(m[1].replaceAll(',', ''), 10),
        output: parseInt(m[2].replaceAll(',', ''), 10)
      };
    }
  },
  {
    name: 'claude',
    pattern: /total\s+tokens?[:\s]+input\s*=\s*(\d[\d,]*)\s+output\s*=\s*(\d[\d,]*)/i,
    extract(m) {
      return {
        input: parseInt(m[1].replaceAll(',', ''), 10),
        output: parseInt(m[2].replaceAll(',', ''), 10)
      };
    }
  }
];

/**
 * Parse token usage from CLI terminal output.
 *
 * Iterates the pattern registry and returns the first match.
 * Returns `null` when no recognized pattern is found — this is
 * expected for backends like cursor-agent that do not print
 * token info.
 *
 * @param {string} text - Cleaned terminal output.
 * @returns {{ input: number, output: number } | null}
 */
export function tokens(text) {
  if (!text) return null;

  for (const entry of TOKEN_PATTERNS) {
    const m = text.match(entry.pattern);
    if (m) return entry.extract(m);
  }

  return null;
}

/**
 * Escape captured output so it cannot interfere with the loreli
 * marker system or break markdown rendering.
 *
 * Strips:
 * - HTML comments that look like loreli markers (`<!-- loreli:... -->`)
 * - Null bytes and other ASCII control characters (except newline/tab)
 *
 * @param {string} text - Raw captured output.
 * @returns {string} Sanitized text safe for embedding in code fences.
 */
export function escape(text) {
  if (!text) return '';
  return text
    .replace(/<!-- loreli:[^>]*-->/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

/**
 * Determine the minimum number of backticks needed for a code fence
 * that will not be broken by backtick sequences in the content.
 *
 * @param {string} text - Content to be fenced.
 * @returns {number} Fence length (at least 3).
 */
function fenceLength(text) {
  let max = 0;
  const re = /`+/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length > max) max = m[0].length;
  }
  return Math.max(3, max + 1);
}

/**
 * Format a complete agent trace block.
 *
 * Produces a marker-delimited `<details>` section suitable for
 * embedding in PR bodies or review comments. The block is wrapped
 * with `loreli:trace` / `loreli:trace-end` markers so downstream
 * consumers can strip it via `excise(body, 'trace')`.
 *
 * Sections are omitted when their data is absent:
 * - `reasoning` — agent-provided summary of approach
 * - `output` — captured terminal output (in a code fence)
 * - `usage` — token counts from `tokens()`
 *
 * @param {string} name - Agent identity name (e.g. 'bumblebee-0').
 * @param {object} data - Trace data.
 * @param {string} [data.reasoning] - Agent-provided reasoning summary.
 * @param {string} [data.output] - Captured terminal output.
 * @param {{ input: number, output: number } | null} [data.usage] - Token usage.
 * @param {string} [data.model] - Model identifier for the usage table.
 * @param {number} [data.duration] - Duration in milliseconds.
 * @returns {string} Complete trace block with markers.
 */
export function format(name, data = {}) {
  const { reasoning, output: raw, usage, model, duration } = data;
  const sections = [];

  if (reasoning) {
    sections.push('### Reasoning\n');
    sections.push(reasoning);
  }

  if (raw) {
    const cleaned = escape(raw);
    const len = fenceLength(cleaned);
    const fence = '`'.repeat(len);
    sections.push('### Output\n');
    sections.push(`${fence}\n${cleaned}\n${fence}`);
  }

  if (usage || model || duration != null) {
    const rows = [];
    if (usage?.input) rows.push(`| Input tokens | ${usage.input.toLocaleString()} |`);
    if (usage?.output) rows.push(`| Output tokens | ${usage.output.toLocaleString()} |`);
    if (model) rows.push(`| Model | ${model} |`);
    if (duration != null) {
      const secs = Math.round(duration / 1000);
      const mins = Math.floor(secs / 60);
      const rem = secs % 60;
      const display = mins > 0 ? `${mins}m ${rem}s` : `${secs}s`;
      rows.push(`| Duration | ${display} |`);
    }
    if (rows.length) {
      sections.push('### Usage\n');
      sections.push('| Metric | Value |\n|--------|-------|');
      sections.push(rows.join('\n'));
    }
  }

  if (!sections.length) return '';

  const body = sections.join('\n\n');
  const startMarker = mark('trace', { agent: name });
  const endMarker = `<!-- loreli:trace-end -->`;

  return [
    startMarker,
    `<details>`,
    `<summary>Agent Trace (${name})</summary>`,
    '',
    body,
    '',
    `</details>`,
    endMarker
  ].join('\n');
}
