/**
 * Loreli marker system — machine-readable HTML comment metadata for GitHub content.
 *
 * Marker format: `<!-- loreli:TYPE key="value" key="value" -->`
 *
 * Decouples workflow-state detection from human-visible text so themed
 * messages can change freely without breaking parsing logic.
 *
 * @module loreli/marker
 */

const PREFIX = 'loreli';

/**
 * Matches a loreli marker with a specific type.
 * Capture group 1: the key-value payload (may be empty).
 *
 * @param {string} type - Marker type to target.
 * @returns {RegExp}
 */
function regex(type) {
  return new RegExp(`<!-- ${PREFIX}:${type}((?:\\s+\\w+="[^"]*")*) -->`);
}

/**
 * Parses `key="value"` pairs from the raw payload string captured by {@link regex}.
 *
 * @param {string} raw - Space-separated key="value" string.
 * @returns {Object<string, string>}
 */
function pairs(raw) {
  const data = {};
  const re = /(\w+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(raw)) !== null) data[m[1]] = m[2];
  return data;
}

/**
 * Produces a loreli marker string.
 *
 * @param {string} type - Marker type (e.g. 'claim', 'signature', 'agent').
 * @param {Object<string, string>} [data] - Key-value pairs to embed.
 * @returns {string} An HTML comment marker.
 * @throws {Error} If type is falsy or empty.
 */
export function mark(type, data) {
  if (!type) throw new Error('type is required');

  const entries = Object.entries(data ?? {});
  const payload = entries.length
    ? ' ' + entries.map(function pair([k, v]) { return `${k}="${v}"`; }).join(' ')
    : '';

  return `<!-- ${PREFIX}:${type}${payload} -->`;
}

/**
 * Checks whether a body contains a marker of the given type.
 *
 * @param {string | null | undefined} body - GitHub comment/PR/discussion body.
 * @param {string} type - Marker type to look for.
 * @returns {boolean}
 */
export function has(body, type) {
  if (!body) return false;
  return regex(type).test(body);
}

/**
 * Extracts the key-value data from the first marker of the given type.
 *
 * @param {string | null | undefined} body - GitHub comment/PR/discussion body.
 * @param {string} type - Marker type to extract.
 * @returns {Object<string, string> | null} Parsed data, or null if not found.
 */
export function parse(body, type) {
  if (!body) return null;
  const m = body.match(regex(type));
  if (!m) return null;
  return pairs(m[1]);
}

/**
 * Removes the first marker of the given type and everything after it,
 * trimming trailing whitespace from the remaining content.
 *
 * @param {string | null | undefined} body - GitHub comment/PR/discussion body.
 * @param {string} type - Marker type to strip from.
 * @returns {string | null | undefined} Body with marker and trailing content removed.
 */
export function strip(body, type) {
  if (body == null || body === '') return body;
  const idx = body.search(regex(type));
  if (idx === -1) return body;
  return body.slice(0, idx).trimEnd();
}
