import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Storage } from 'loreli/session';

import { Workflow } from '../src/index.js';

/**
 * Minimal orchestrator stub that provides the interface Workflow expects.
 * Uses real Maps and arrays — no mock frameworks.
 */
function createOrchestrator(storage, sessionId) {
  const agents = new Map();
  return {
    agents,
    storage: storage ?? null,
    sessionId: sessionId ?? null,
    identityRegistry: {
      pair(identity, candidates) {
        return candidates.find(function match(c) {
          return c.identity?.provider !== identity.provider;
        }) ?? null;
      }
    }
  };
}

/**
 * Minimal agent with identity and role for filtering tests.
 */
function createAgent(name, role, provider = 'openai') {
  return {
    identity: { name, provider },
    role,
    sent: [],
    async send(prompt) { this.sent.push(prompt); }
  };
}

describe('loreli/workflow', function loreliWorkflow() {
  let tmpDir;

  beforeEach(async function setup() {
    tmpDir = await mkdtemp(join(tmpdir(), 'workflow-test-'));
  });

  describe('Workflow (abstract)', function abstractSuite() {
    it('cannot be instantiated directly without static role', function cannotInstantiate() {
      const orch = createOrchestrator();
      assert.throws(
        () => new Workflow(orch, {}),
        { message: /static role/ }
      );
    });
  });

  describe('subclass behavior', function subclassSuite() {
    let TestWorkflow;
    let templatePath;

    beforeEach(async function setupTemplate() {
      templatePath = join(tmpDir, 'test-prompt.md');
      // Triple-mustache to avoid HTML escaping of slashes in repo names
      await writeFile(templatePath, 'Hello {{{name}}}, you are {{{role}}} on {{{repo}}}.');

      TestWorkflow = class TestWorkflow extends Workflow {
        static role = 'action';
        static template = templatePath;

        reactor() {
          return { scan: this.scan.bind(this) };
        }

        events() {
          return { removed: this.onRemoved.bind(this) };
        }

        async scan() { return 'scanned'; }
        onRemoved() { return 'removed'; }
      };
    });

    describe('#agents', function agentsSuite() {
      it('filters orchestrator agents by this role', function filtersAgents() {
        const orch = createOrchestrator();
        orch.agents.set('optimus-0', createAgent('optimus-0', 'action'));
        orch.agents.set('megatron-0', createAgent('megatron-0', 'reviewer'));
        orch.agents.set('jazz-0', createAgent('jazz-0', 'action'));

        const wf = new TestWorkflow(orch, {});
        const result = wf.agents();
        assert.equal(result.length, 2);
        assert.ok(result.every(function isAction(a) { return a.role === 'action'; }));
      });

      it('returns empty array when no agents match', function noMatch() {
        const orch = createOrchestrator();
        orch.agents.set('megatron-0', createAgent('megatron-0', 'reviewer'));

        const wf = new TestWorkflow(orch, {});
        assert.deepEqual(wf.agents(), []);
      });
    });

    describe('#render', function renderSuite() {
      it('renders the template with Mustache variables', async function rendersTemplate() {
        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});

        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });
        assert.ok(result.includes('Hello optimus-0'));
        assert.ok(result.includes('you are action'));
        assert.ok(result.includes('on owner/repo'));
      });
    });

    describe('#renderFrom', function renderFromSuite() {
      it('renders an arbitrary template path', async function rendersArbitrary() {
        const otherPath = join(tmpDir, 'other.md');
        await writeFile(otherPath, 'Cross-role: {{name}} reviews {{target}}.');

        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});

        const result = await wf.renderFrom(otherPath, { name: 'megatron-0', target: 'PR #42' });
        assert.ok(result.includes('Cross-role: megatron-0'));
        assert.ok(result.includes('reviews PR #42'));
      });
    });

    describe('#dispatch', function dispatchSuite() {
      it('renders template and sends to agent', async function dispatches() {
        const orch = createOrchestrator();
        const agent = createAgent('optimus-0', 'action');
        const wf = new TestWorkflow(orch, {});

        await wf.dispatch(agent, { name: 'optimus-0', repo: 'owner/repo' });
        assert.equal(agent.sent.length, 1);
        assert.ok(agent.sent[0].includes('Hello optimus-0'));
      });
    });

    describe('#pair', function pairSuite() {
      it('delegates to orchestrator identity registry', function delegates() {
        const orch = createOrchestrator();
        const agents = [
          createAgent('optimus-0', 'action', 'openai'),
          createAgent('megatron-0', 'reviewer', 'anthropic')
        ];
        for (const a of agents) orch.agents.set(a.identity.name, a);

        const wf = new TestWorkflow(orch, {});
        const match = wf.pair(
          agents[0].identity,
          [agents[1]]
        );
        assert.ok(match);
        assert.equal(match.identity.provider, 'anthropic');
      });
    });

    describe('#reactor', function reactorSuite() {
      it('returns registered handler map', function returnsHandlers() {
        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});
        const handlers = wf.reactor();
        assert.equal(typeof handlers.scan, 'function');
      });
    });

    describe('#events', function eventsSuite() {
      it('returns registered event listener map', function returnsEvents() {
        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});
        const evts = wf.events();
        assert.equal(typeof evts.removed, 'function');
      });
    });

    describe('#saveTask', function saveTaskSuite() {
      let storageDir;
      let storage;

      beforeEach(async function setupStorage() {
        storageDir = await mkdtemp(join(tmpdir(), 'workflow-task-'));
        storage = new Storage({ home: storageDir });
        await storage.init('wf-task-test');
        await storage.save('wf-task-test', 'optimus-0', {
          identity: { name: 'optimus-0', provider: 'openai' },
          role: 'action',
          repo: 'owner/repo',
          task: null
        });
      });

      afterEach(async function teardownStorage() {
        await rm(storageDir, { recursive: true, force: true });
      });

      it('writes task context to the agent session in storage', async function writesTask() {
        const orch = createOrchestrator(storage, 'wf-task-test');
        const wf = new TestWorkflow(orch, {});

        await wf.saveTask('optimus-0', { type: 'review_pr', pr: 42 });

        const loaded = await storage.load('wf-task-test', 'optimus-0');
        assert.deepEqual(loaded.task, { type: 'review_pr', pr: 42 });
      });

      it('preserves other session fields when writing task', async function preservesFields() {
        const orch = createOrchestrator(storage, 'wf-task-test');
        const wf = new TestWorkflow(orch, {});

        await wf.saveTask('optimus-0', { type: 'revise_discussion', discussion: 7 });

        const loaded = await storage.load('wf-task-test', 'optimus-0');
        assert.equal(loaded.identity.name, 'optimus-0');
        assert.equal(loaded.role, 'action');
        assert.equal(loaded.repo, 'owner/repo');
        assert.deepEqual(loaded.task, { type: 'revise_discussion', discussion: 7 });
      });

      it('is a no-op when sessionId is missing', async function noSession() {
        const orch = createOrchestrator(storage, null);
        const wf = new TestWorkflow(orch, {});

        // Should not throw
        await wf.saveTask('optimus-0', { type: 'review_pr', pr: 1 });

        // Data should be unchanged
        const loaded = await storage.load('wf-task-test', 'optimus-0');
        assert.equal(loaded.task, null);
      });
    });
  });
});
