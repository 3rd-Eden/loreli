/**
 * ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 * ┃                        DO NOT MODIFY TO MAKE PASS                    ┃
 * ┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫
 * ┃                                                                      ┃
 * ┃  These tests validate the FULL autonomous Loreli workflow using       ┃
 * ┃  real AI agents, real GitHub, and default configuration.              ┃
 * ┃                                                                      ┃
 * ┃  EVERY failure is a bug in the system — not in the test.             ┃
 * ┃                                                                      ┃
 * ┃  Rules:                                                              ┃
 * ┃   - Do NOT add skip guards or conditional skips.                     ┃
 * ┃   - Do NOT tune config values to make tests pass faster.             ┃
 * ┃   - Do NOT add cleanup/teardown hooks — the workflow cleans itself.  ┃
 * ┃   - Do NOT increase timeouts to work around slow behavior.           ┃
 * ┃   - Do NOT mock, stub, or fake any part of the system.               ┃
 * ┃   - Do NOT make API calls that simulate agent behavior.              ┃
 * ┃                                                                      ┃
 * ┃  If a test fails, fix the system — not the test.                     ┃
 * ┃                                                                      ┃
 * ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Loreli } from '../packages/mcp/src/index.js';

// ── Timeouts ────────────────────────────────────────────
// All values account for the 60s default reactor tick interval
// and real AI agent execution time. These are observation
// windows, not behavioral tuning.

/** Time for planners to create discussions and undergo review. */
export const PLAN_TIMEOUT = 10 * 60 * 1000;

/** Time for reactor to promote approved discussions to issues. */
export const PROMOTE_TIMEOUT = 5 * 60 * 1000;

/** Time for action agent to claim issue + open PR. */
export const WORK_TIMEOUT = 15 * 60 * 1000;

/** Time for full review cycle to reach approval (may include multiple rounds). */
export const REVIEW_TIMEOUT = 20 * 60 * 1000;

/** Time for reactor to detect approval and merge. */
export const MERGE_TIMEOUT = 5 * 60 * 1000;

/** Time for GitHub to auto-close the linked issue after merge. */
export const CLOSE_TIMEOUT = 3 * 60 * 1000;

/** Time for stall detection to kill idle agents (default stall is 10min, kill at 3x = 30min). */
export const CLEANUP_TIMEOUT = 35 * 60 * 1000;

/** Default polling interval between checks — half the 60s reactor tick. */
export const POLL_INTERVAL = 30 * 1000;

/** Test repository — overridable via LORELI_TEST_REPO env var. */
export const TEST_REPO = process.env.LORELI_TEST_REPO ?? 'akazemier-godaddy/loreli-agents';

// ── Poll ────────────────────────────────────────────────

/**
 * Generic polling loop. Calls `fn()` every `intervalMs`, returns
 * result when truthy, throws after `timeoutMs`.
 *
 * @param {function} fn - Async check function. Return truthy to resolve.
 * @param {number} timeoutMs - Maximum time to wait before throwing.
 * @param {number} [intervalMs] - Interval between checks.
 * @returns {Promise<*>} The first truthy return value from `fn`.
 * @throws {Error} When deadline expires without truthy result.
 */
export async function poll(fn, timeoutMs, intervalMs = POLL_INTERVAL) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await new Promise(function wait(r) { setTimeout(r, intervalMs); });
  }

  throw new Error(`poll timed out after ${Math.round(timeoutMs / 1000)}s`);
}

// ── Setup ───────────────────────────────────────────────

/**
 * Create a Loreli MCP server with InMemoryTransport and connect
 * a test client. Returns the loreli instance and connected client.
 *
 * Uses default home (~/.loreli/) and default configuration — no
 * overrides. If the defaults can't sustain the workflow, that is a bug.
 *
 * @returns {Promise<{loreli: Loreli, client: Client}>}
 */
export async function setup() {
  const loreli = new Loreli();

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await loreli.start(serverTransport);

  const client = new Client({ name: 'e2e-test', version: '0.0.0' });
  await client.connect(clientTransport);

  return { loreli, client };
}
