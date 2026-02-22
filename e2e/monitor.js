#!/usr/bin/env node

/**
 * E2E test monitor — event-driven observation of a running E2E test.
 *
 * Watches `~/.loreli/loreli.log` and the node:test terminal output
 * for lifecycle events. Reports agent spawns, tool calls, tick
 * progress, test pass/fail results, and workflow phase transitions
 * as they happen — no blind sleep-polling.
 *
 * Usage:
 *   node e2e/monitor.js                     # auto-detect running test
 *   node e2e/monitor.js <terminal-file>     # watch specific terminal
 *
 * The monitor exits when it detects an `exit_code` footer in the
 * terminal output, or when the loreli log goes silent for 5 minutes.
 */

import { createReadStream, statSync, existsSync, watch } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readdir, readFile } from 'node:fs/promises';

const LOG_PATH = join(homedir(), '.loreli', 'loreli.log');

/** Max silence before the monitor considers the test stalled. */
const SILENCE_TIMEOUT = 5 * 60 * 1000;

/** Lifecycle events worth surfacing from the loreli log. */
const LIFECYCLE_PATTERNS = [
  /tick start/,
  /tick end/,
  /spawned|killed|removed|dormant/,
  /plan\/(create|verdict)/,
  /review:|revise:|promote:|land:|forward:|scan:/,
  /merged|approved|gated/,
  /dispatch/,
  /enlisting/,
  /issue created/,
  /stall/,
  /reap/,
  /error|Error|ERR/
];

/** Terminal markers that indicate an E2E run is active. */
const E2E_MARKERS = [
  'e2e/single/full-workflow.test.js',
  'e2e/multi/workflow.test.js',
  'e2e/multi/patrol.test.js'
];

/** ANSI color codes for terminal output. */
const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  bold: '\x1b[1m'
};

/**
 * Format a loreli log line into a compact, readable summary.
 *
 * @param {string} raw - Raw JSON log line.
 * @returns {string|null} Formatted string, or null to skip.
 */
function format(raw) {
  try {
    const entry = JSON.parse(raw);
    const time = new Date(entry.timestamp).toLocaleTimeString();
    const pkg = entry.package ?? '?';
    const msg = entry.message ?? '';
    const level = entry.level ?? 'info';

    const color = level === 'error' ? COLORS.red
      : level === 'warn' ? COLORS.yellow
      : level === 'info' ? COLORS.green
      : COLORS.dim;

    return `${COLORS.dim}${time}${COLORS.reset} ${color}[${pkg}]${COLORS.reset} ${msg}`;
  } catch {
    return null;
  }
}

/**
 * Detect whether terminal content belongs to a running E2E session.
 *
 * @param {string} content - Full terminal file content.
 * @returns {boolean} True when known E2E command markers are present.
 */
function hasE2eMarker(content) {
  return E2E_MARKERS.some(function includesMarker(marker) {
    return content.includes(marker);
  });
}

/**
 * Tail a file from a given byte offset, yielding new lines as they appear.
 * Uses fs.watch for event-driven notification instead of polling.
 *
 * @param {string} path - File to tail.
 * @param {number} offset - Byte offset to start from.
 * @param {AbortSignal} signal - Abort signal to stop tailing.
 * @returns {AsyncGenerator<string>}
 */
async function* tail(path, offset, signal) {
  let position = offset;

  while (!signal.aborted) {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat || stat.size <= position) {
      // Wait for file change or timeout
      await new Promise(function wait(resolve) {
        if (signal.aborted) { resolve(); return; }

        const watcher = watch(path, function changed() {
          watcher.close();
          clearTimeout(timer);
          resolve();
        });

        const timer = setTimeout(function timeout() {
          watcher.close();
          resolve();
        }, 5000);

        signal.addEventListener('abort', function abort() {
          watcher.close();
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      continue;
    }

    // Read new bytes
    const stream = createReadStream(path, { start: position, encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });

    for await (const line of rl) {
      if (signal.aborted) break;
      position += Buffer.byteLength(line, 'utf8') + 1;
      yield line;
    }

    stream.destroy();
  }
}

/**
 * Find the terminal file for a running E2E test by scanning
 * the Cursor terminals directory for the test command.
 *
 * @returns {Promise<string|null>} Path to the terminal file.
 */
async function detect() {
  const slug = process.cwd().replace(/\//g, '-').replace(/^-/, '');
  const base = join(homedir(), '.cursor', 'projects', slug, 'terminals');

  if (!existsSync(base)) return null;

  const files = await readdir(base);
  for (const file of files.sort().reverse()) {
    if (!file.endsWith('.txt')) continue;
    const full = join(base, file);
    const content = await readFile(full, 'utf8');
    if (hasE2eMarker(content) && !content.includes('exit_code:')) {
      return full;
    }
  }

  return null;
}

/**
 * Watch a terminal file for node:test output (pass/fail lines).
 *
 * @param {string} path - Terminal file path.
 * @param {AbortSignal} signal - Abort signal.
 */
async function watchTerminal(path, signal) {
  const stat = statSync(path, { throwIfNoEntry: false });
  const offset = stat?.size ?? 0;

  for await (const line of tail(path, 0, signal)) {
    // Test results
    if (line.includes('✔') || line.includes('✖')) {
      const color = line.includes('✔') ? COLORS.green : COLORS.red;
      console.log(`${COLORS.bold}${color}[test]${COLORS.reset} ${line.trim()}`);
    }
    // Summary lines
    if (line.match(/^ℹ (tests|pass|fail|duration)/)) {
      console.log(`${COLORS.cyan}[summary]${COLORS.reset} ${line.trim()}`);
    }
    // Exit
    if (line.startsWith('exit_code:')) {
      const code = line.split(':')[1]?.trim();
      const color = code === '0' ? COLORS.green : COLORS.red;
      console.log(`\n${color}${COLORS.bold}=== E2E FINISHED (exit ${code}) ===${COLORS.reset}`);
      return;
    }
  }
}

/**
 * Watch the loreli log for lifecycle events.
 *
 * @param {AbortSignal} signal - Abort signal.
 */
async function watchLog(signal) {
  if (!existsSync(LOG_PATH)) {
    console.log(`${COLORS.yellow}[monitor]${COLORS.reset} loreli log not found at ${LOG_PATH} — skipping log watch`);
    return;
  }

  // Start from current end of file to avoid replaying history
  const stat = statSync(LOG_PATH);
  let lastEvent = Date.now();

  for await (const line of tail(LOG_PATH, stat.size, signal)) {
    const matches = LIFECYCLE_PATTERNS.some(function test(p) { return p.test(line); });
    if (!matches) continue;

    lastEvent = Date.now();
    const formatted = format(line);
    if (formatted) console.log(formatted);
  }
}

// ── Main ─────────────────────────────────────────────────

const terminalPath = process.argv[2] ?? await detect();

if (!terminalPath) {
  console.log(`${COLORS.yellow}[monitor]${COLORS.reset} No running E2E test detected.`);
  console.log(`${COLORS.dim}Usage: node e2e/monitor.js [terminal-file]${COLORS.reset}`);
  process.exit(1);
}

console.log(`${COLORS.cyan}${COLORS.bold}[monitor]${COLORS.reset} Watching E2E test: ${terminalPath}`);
console.log(`${COLORS.cyan}[monitor]${COLORS.reset} Loreli log: ${LOG_PATH}`);
console.log(`${COLORS.dim}─────────────────────────────────────────────${COLORS.reset}\n`);

const controller = new AbortController();

// Run both watchers concurrently — terminal watcher resolves on exit_code
await Promise.race([
  watchTerminal(terminalPath, controller.signal),
  watchLog(controller.signal)
]);

controller.abort();
process.exit(0);
