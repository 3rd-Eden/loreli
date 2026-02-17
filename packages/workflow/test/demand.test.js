/**
 * Workflow.demand() base class tests.
 *
 * Verifies the default demand signal returns zero across all fields,
 * establishing the contract that subclasses override.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Workflow } from '../src/index.js';

/**
 * Concrete subclass for testing — Workflow is abstract and requires
 * a static role to be defined.
 */
class TestWorkflow extends Workflow {
  static role = 'test';
}

describe('Workflow', function workflowSuite() {
  describe('#demand()', function demandSuite() {
    it('returns zero demand by default', async function zeroDemand() {
      const workflow = new TestWorkflow(
        { agents: new Map() },
        {}
      );
      const signal = await workflow.demand('owner/repo');
      assert.deepEqual(signal, { workload: 0, supply: 0, deficit: 0 });
    });

    it('always returns non-negative deficit', async function nonNegative() {
      const workflow = new TestWorkflow(
        { agents: new Map() },
        {}
      );
      const signal = await workflow.demand('owner/repo');
      assert.ok(signal.deficit >= 0);
    });
  });
});
