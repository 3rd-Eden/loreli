/**
 * ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 * ┃                        DO NOT MODIFY TO MAKE PASS                    ┃
 * ┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫
 * ┃                                                                      ┃
 * ┃  This test isolates planner plan-mode bootstrap and validates that    ┃
 * ┃  a real planner produces at least one Loreli discussion.              ┃
 * ┃                                                                      ┃
 * ┃  EVERY failure is a bug in the system — not in the test.             ┃
 * ┃                                                                      ┃
 * ┃  Rules:                                                              ┃
 * ┃   - Do NOT add skip guards or conditional skips.                     ┃
 * ┃   - Do NOT tune config values to make tests pass faster.             ┃
 * ┃   - Do NOT increase timeouts to work around slow behavior.           ┃
 * ┃   - Do NOT mock, stub, or fake any part of the system.               ┃
 * ┃                                                                      ┃
 * ┃  If this fails, fix planner bootstrap/remediation logic.             ┃
 * ┃                                                                      ┃
 * ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  setup, poll, TEST_REPO, skipForTopology, PLAN_TIMEOUT
} from '../shared/helpers.js';

/**
 * Objective used to trigger planner discussion creation.
 *
 * @type {string}
 */
const OBJECTIVE = [
  'Write a program in JavaScript that takes in a number greater than or equal to 0',
  'and outputs its representation in hexadecimal (base 16).',
  'This should be added to a folder called "code-golf".',
  'Your submission should be named after your agent name, and the issue number of your task.',
  'Include a README.md in the code-golf folder describing the work.',
  '',
  'Requirements:',
  '- No built-in hexadecimal functions.',
  '- More generally, any base conversion function is considered to be disallowed.',
  '- Letters can be uppercase or lowercase.',
  '- It should work at least for all inputs greater than 0 up to the language\'s default type limit.',
  '- Leading zeros in the output is fine.',
  '- This is code-golf, so shortest code wins.'
].join('\n');

const TOPOLOGY_SKIP = await skipForTopology('multi');
if (TOPOLOGY_SKIP) console.log(`[e2e] Skipping multi/planner-plan-mode.test.js: ${TOPOLOGY_SKIP}`);

describe('E2E: planner plan-mode bootstrap', { skip: Boolean(TOPOLOGY_SKIP) }, function plannerPlanMode() {
  it('cursor planner in plan mode creates at least one Loreli discussion', async function planningCreatesDiscussion() {
    const { loreli, client } = await setup();
    let categoryId = null;
    let lastPane = '';

    try {
      const started = await client.callTool({
        name: 'start',
        arguments: { repo: TEST_REPO }
      });
      assert.ok(!started.isError, `start failed: ${started.content?.[0]?.text}`);

      const addPlanner = await client.callTool({
        name: 'add_agent',
        arguments: { role: 'planner', provider: 'cursor-openai' }
      });
      assert.ok(!addPlanner.isError, `add_agent planner failed: ${addPlanner.content?.[0]?.text}`);

      const planners = [...loreli.ctx.orchestrator.agents.values()]
        .filter(function isPlanner(agent) { return agent.role === 'planner'; });
      assert.ok(planners.length >= 1, 'expected at least one planner agent');
      assert.equal(planners[0].backend, 'cursor', 'expected cursor backend for cursor-openai provider');
      assert.ok(planners[0].command?.includes('--plan'),
        `planner command should include --plan, got: ${planners[0].command}`);

      const planned = await client.callTool({
        name: 'start_planning',
        arguments: { repo: TEST_REPO, objective: OBJECTIVE }
      });
      assert.ok(!planned.isError, `start_planning failed: ${planned.content?.[0]?.text}`);

      categoryId = loreli.ctx.categoryId;
      assert.ok(categoryId, 'categoryId should be set after start_planning');

      const hub = loreli.ctx.hub;
      let discussions;
      try {
        discussions = await poll(async function checkDiscussion() {
          const list = await hub.discussions(TEST_REPO, categoryId);
          const open = list.filter(function notClosed(discussion) { return !discussion.closed; });
          if (open.length >= 1) return open;

          const livePlanner = [...loreli.ctx.orchestrator.agents.values()]
            .find(function firstPlanner(agent) { return agent.role === 'planner'; });
          if (livePlanner?.capture) {
            try { lastPane = await livePlanner.capture(160); } catch { /* capture best-effort */ }
          }
          return null;
        }, PLAN_TIMEOUT);
      } catch (err) {
        const context = lastPane
          ? `\nLast planner pane snapshot:\n${lastPane}`
          : '\nLast planner pane snapshot unavailable.';
        throw new Error(`${err.message}${context}`);
      }

      assert.ok(discussions.length >= 1,
        `planner should create at least 1 discussion (got ${discussions.length})`);
    } finally {
      await client.callTool({
        name: 'stop',
        arguments: { action: 'halt' }
      }).catch(function ignoreHaltError() {});
    }
  }, PLAN_TIMEOUT + 180000);
});
