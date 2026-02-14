/**
 * Agent output processing utilities.
 *
 * Handles cleaning, truncating, and formatting captured terminal output
 * from CLI-backed agents. Used by the orchestrator's relay and any other
 * consumer that reads agent pane output.
 */

/**
 * Regex to strip ANSI escape codes from terminal output.
 * Matches both CSI sequences (e.g. `\x1b[31m`) and OSC sequences
 * (e.g. `\x1b]0;title\x07`).
 *
 * @type {RegExp}
 */
export const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/g;

/**
 * Default maximum characters for truncated output.
 *
 * @type {number}
 */
export const MAX_CHARS = 12000;

/**
 * Strip ANSI escape codes from a string.
 *
 * @param {string} text - Raw terminal output.
 * @returns {string} Clean text without ANSI codes.
 */
export function strip(text) {
  return text.replace(ANSI_RE, '');
}

/**
 * Truncate text to a maximum length, keeping the tail.
 *
 * When the input exceeds `max` characters, the beginning is removed
 * and a `...(truncated)` prefix is prepended. This preserves the most
 * recent output which is typically the most relevant.
 *
 * @param {string} text - Text to truncate.
 * @param {number} [max=MAX_CHARS] - Maximum character count.
 * @returns {string} Truncated text, or original if under the limit.
 */
export function truncate(text, max = MAX_CHARS) {
  if (text.length <= max) return text;
  return `...(truncated)\n${text.slice(-max)}`;
}

/**
 * Clean agent output: strip ANSI codes, then truncate.
 *
 * Convenience function combining both operations in the standard order.
 *
 * @param {string} text - Raw terminal output.
 * @param {number} [max=MAX_CHARS] - Maximum character count.
 * @returns {string} Cleaned and truncated text.
 */
export function clean(text, max = MAX_CHARS) {
  return truncate(strip(text), max);
}
