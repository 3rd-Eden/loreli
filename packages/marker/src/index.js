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
 * HTML-entity-encode a marker value so `"`, `&`, `<`, and `>` are safe
 * inside the `key="value"` format within an HTML comment.
 *
 * @param {string} value - Raw value string.
 * @returns {string} Encoded value (no literal `"`, `&`, `<`, or `>`).
 */
function encode(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Decode HTML entities produced by {@link encode} back to raw characters.
 *
 * @param {string} value - Encoded value string.
 * @returns {string} Original value with entities resolved.
 */
function decode(value) {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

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
 * Values are HTML-entity-decoded so callers receive the original strings.
 *
 * @param {string} raw - Space-separated key="value" string.
 * @returns {Object<string, string>}
 */
function pairs(raw) {
  const data = {};
  const re = /(\w+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(raw)) !== null) data[m[1]] = decode(m[2]);
  return data;
}

/**
 * Produces a loreli marker string. Values are HTML-entity-encoded so
 * special characters (`"`, `&`, `<`, `>`) do not break the marker format
 * or prematurely close the HTML comment.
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
    ? ' ' + entries.map(function pair([k, v]) { return `${k}="${encode(v)}"`; }).join(' ')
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

/**
 * Removes the last marker of the given type and everything after it,
 * trimming trailing whitespace from the remaining content.
 *
 * Use when multiple markers exist and only the trailing one should be
 * removed (e.g. duplicate signatures at end of body).
 *
 * @param {string | null | undefined} body - GitHub comment/PR/discussion body.
 * @param {string} type - Marker type to strip from.
 * @returns {string | null | undefined} Body with last marker and trailing content removed.
 */
export function stripLast(body, type) {
  if (body == null || body === '') return body;
  const re = new RegExp(regex(type).source, 'g');
  let lastIdx = -1;
  let m;
  while ((m = re.exec(body)) !== null) lastIdx = m.index;
  if (lastIdx === -1) return body;
  return body.slice(0, lastIdx).trimEnd();
}

/**
 * Removes content between paired markers of the given type.
 *
 * Finds the opening `<!-- loreli:TYPE ... -->` and the closing
 * `<!-- loreli:TYPE-end -->`, removes both markers and everything
 * between them, and collapses extra blank lines at the join point.
 *
 * Unlike {@link strip}, which removes a marker and everything after it,
 * `excise` removes only the delimited section and preserves content on
 * both sides. Designed for trace blocks and other self-contained sections
 * embedded within larger bodies.
 *
 * @param {string | null | undefined} body - GitHub comment/PR/discussion body.
 * @param {string} type - Marker type to excise (matches TYPE and TYPE-end).
 * @returns {string | null | undefined} Body with the marker-delimited section removed.
 */
export function excise(body, type) {
  if (body == null || body === '') return body;
  const startIdx = body.search(regex(type));
  if (startIdx === -1) return body;

  const endMarker = new RegExp(`<!-- ${PREFIX}:${type}-end -->`);
  const after = body.slice(startIdx);
  const endMatch = endMarker.exec(after);
  if (!endMatch) return body;

  const endIdx = startIdx + endMatch.index + endMatch[0].length;
  const before = body.slice(0, startIdx);
  const rest = body.slice(endIdx);

  // Collapse extra blank lines at the join point
  return (before.replace(/\n+$/, '') + rest.replace(/^\n+/, '\n')).trim();
}
