/**
 * Prompt-driven LLM classification.
 *
 * Loads a named Mustache template from disk, renders it with the provided
 * content and variables, sends the result through `backends.oneshot()`,
 * and returns the parsed JSON response. The prompt template defines the
 * response shape — classify is generic plumbing.
 *
 * @module loreli/classify
 */

import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Mustache from 'mustache';

const __dirname = dirname(fileURLToPath(import.meta.url));
const prompts = join(__dirname, '..', 'prompts');

/**
 * Extract a JSON object from LLM response text.
 *
 * LLMs sometimes wrap JSON in markdown fences or add preamble.
 * This extracts the first `{...}` block from the response.
 *
 * @param {string} raw - Raw LLM response.
 * @returns {object} Parsed JSON object.
 * @throws {Error} When no valid JSON is found in the response.
 */
function extract(raw) {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const json = fenced ? fenced[1].trim() : raw.trim();

  const start = json.indexOf('{');
  const end = json.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('classify: LLM response contains no JSON object');
  }

  try {
    return JSON.parse(json.slice(start, end + 1));
  } catch (err) {
    throw new Error(`classify: failed to parse JSON from LLM response — ${err.message}`);
  }
}

/**
 * Run a named classification prompt against content via LLM.
 *
 * Loads `prompts/<name>.md`, renders it with Mustache using `content`
 * and any extra `vars`, sends the rendered prompt through
 * `backends.oneshot()`, and returns the parsed JSON from the response.
 *
 * @param {string} name - Prompt template name (resolves to `prompts/<name>.md`).
 * @param {string} content - Text to classify — injected as `{{{content}}}`.
 * @param {object} opts - Options.
 * @param {object} opts.backends - BackendRegistry instance with a `oneshot()` method. Required.
 * @param {object} [opts.config] - Config instance for model/timeout resolution.
 * @param {string} [opts.model] - Model alias override.
 * @param {number} [opts.timeout] - Timeout for the oneshot call in ms.
 * @param {object} [opts.vars] - Extra Mustache variables beyond `content`.
 * @returns {Promise<object>} Parsed JSON from the LLM response. Shape is prompt-defined.
 * @throws {Error} When backends is missing, template not found, oneshot fails, or response has no valid JSON.
 */
export async function classify(name, content, opts = {}) {
  const { backends, config, model, timeout, vars } = opts;

  if (!backends) throw new Error('classify() requires a backends instance');

  const path = join(prompts, `${name}.md`);
  const template = await readFile(path, 'utf8');
  const rendered = Mustache.render(template, { content, ...vars });

  const raw = await backends.oneshot(rendered, {
    model: model ?? config?.get?.('classify.model') ?? 'fast',
    config,
    timeout: timeout ?? config?.get?.('classify.timeout') ?? 30000
  });

  return extract(raw);
}
