import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';

import { Workflow } from '../src/index.js';

/**
 * Minimal orchestrator stub that provides the interface Workflow expects.
 * Uses real Maps and arrays — no mock frameworks.
 *
 * @param {object} [storage]
 * @param {string} [sessionId]
 * @param {object} [cfg] - Config instance (or null).
 * @returns {object}
 */
function createOrchestrator(storage, sessionId, cfg) {
  const agents = new Map();
  return {
    agents,
    storage: storage ?? null,
    sessionId: sessionId ?? null,
    cfg: cfg ?? null,
    repo: null,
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

      it('prepends the autonomous-mode preamble to every rendered prompt', async function preambleInjected() {
        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});

        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });
        const lower = result.toLowerCase();

        assert.ok(lower.includes('autonomous'),
          'rendered prompt must include the preamble autonomous directive');
        assert.ok(lower.includes('never ask') || lower.includes('do not ask'),
          'preamble must prohibit asking clarifying questions');
        assert.ok(lower.includes('headless') || lower.includes('non-interactive') || lower.includes('no human'),
          'preamble must explain there is no human to respond');
        assert.ok(lower.includes('agents.md'),
          'preamble must explicitly require AGENTS.md policy preflight');
      });

      it('places the preamble before the role-specific template content', async function preambleFirst() {
        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});

        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });
        const lower = result.toLowerCase();
        const preambleIdx = lower.indexOf('autonomous');
        const templateIdx = lower.indexOf('hello optimus-0');

        assert.ok(preambleIdx < templateIdx,
          'preamble must appear before the role-specific template content');
      });

      it('injects per-role custom prompt from workflows.{role}.prompt config', async function customPrompt() {
        const cfg = new Config();
        cfg.merge({ workflows: { action: { prompt: '.loreli/action-prompt.md' } } });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const hub = {
          async read(repo, path) {
            if (path === '.loreli/action-prompt.md') {
              return { content: 'Use our internal API at https://api.example.com for all requests.' };
            }
            return null;
          }
        };

        const wf = new TestWorkflow(orch, hub);
        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });

        assert.ok(result.includes('https://api.example.com'),
          'rendered prompt must include the role-specific custom prompt content');
      });

      it('ignores prompts for other roles', async function ignoresOtherRoles() {
        const cfg = new Config();
        cfg.merge({ workflows: { reviewer: { prompt: '.loreli/reviewer.md' } } });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        let called = false;
        const hub = {
          async read() { called = true; return { content: 'Reviewer rules.' }; }
        };

        const wf = new TestWorkflow(orch, hub);
        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });

        assert.ok(!called, 'hub.read must not be called for a different role');
        assert.ok(!result.includes('Reviewer rules'),
          'reviewer prompt must not appear in action render');
      });

      it('places custom prompt between preamble and role-specific template', async function customPromptOrder() {
        const cfg = new Config();
        cfg.merge({ workflows: { action: { prompt: 'project-rules.md' } } });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const hub = {
          async read() {
            return { content: '<project-rules>Follow coding standards X and Y.</project-rules>' };
          }
        };

        const wf = new TestWorkflow(orch, hub);
        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });

        const preambleIdx = result.toLowerCase().indexOf('autonomous');
        const customIdx = result.indexOf('project-rules');
        const templateIdx = result.indexOf('Hello optimus-0');

        assert.ok(preambleIdx < customIdx, 'preamble must come before custom prompt');
        assert.ok(customIdx < templateIdx, 'custom prompt must come before role template');
      });

      it('skips custom prompt when workflows.{role}.prompt is not configured', async function noCustomPrompt() {
        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});

        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });
        assert.ok(result.includes('Hello optimus-0'),
          'prompt still renders normally without custom prompt');
      });

      it('skips custom prompt gracefully when hub.read returns null', async function hubReturnsNull() {
        const cfg = new Config();
        cfg.merge({ workflows: { action: { prompt: 'nonexistent.md' } } });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const hub = { async read() { return null; } };

        const wf = new TestWorkflow(orch, hub);
        const result = await wf.render({ name: 'optimus-0', repo: 'owner/repo' });

        assert.ok(result.includes('Hello optimus-0'),
          'prompt renders without custom content when file is missing');
      });

      it('caches custom prompt content after first load', async function cachesCustom() {
        let calls = 0;
        const cfg = new Config();
        cfg.merge({ workflows: { action: { prompt: 'cached.md' } } });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const hub = {
          async read() { calls++; return { content: 'Cached content.' }; }
        };

        const wf = new TestWorkflow(orch, hub);
        await wf.render({ name: 'a', repo: 'r' });
        await wf.render({ name: 'b', repo: 'r' });

        assert.equal(calls, 1, 'hub.read should only be called once');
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

      it('prepends the autonomous-mode preamble to cross-role renders', async function preambleCrossRole() {
        const otherPath = join(tmpDir, 'other.md');
        await writeFile(otherPath, 'Cross-role: {{name}} reviews {{target}}.');

        const orch = createOrchestrator();
        const wf = new TestWorkflow(orch, {});

        const result = await wf.renderFrom(otherPath, { name: 'megatron-0', target: 'PR #42' });
        const lower = result.toLowerCase();

        assert.ok(lower.includes('autonomous'),
          'renderFrom must also include the preamble');
      });

      it('injects workflow-role custom prompt in renderFrom when role override is omitted', async function customPromptRenderFrom() {
        const otherPath = join(tmpDir, 'cross.md');
        await writeFile(otherPath, 'Cross-role: {{name}}.');

        const cfg = new Config();
        cfg.merge({ workflows: { action: { prompt: 'team-rules.md' } } });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const hub = {
          async read() { return { content: 'Always pair-program on critical paths.' }; }
        };

        const wf = new TestWorkflow(orch, hub);
        const result = await wf.renderFrom(otherPath, { name: 'jazz-0' });

        assert.ok(result.includes('Always pair-program'),
          'renderFrom must include custom prompt content');
        assert.ok(result.includes('Cross-role: jazz-0'),
          'renderFrom must still render the template');
      });

      it('uses role override for cross-role custom prompt resolution', async function customPromptRenderFromOverride() {
        const otherPath = join(tmpDir, 'cross-role.md');
        await writeFile(otherPath, 'Cross-role: {{name}}.');

        const cfg = new Config();
        cfg.merge({
          workflows: {
            action: { prompt: 'action-rules.md' },
            reviewer: { prompt: 'reviewer-rules.md' }
          }
        });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const hub = {
          async read(repo, path) {
            if (path === 'reviewer-rules.md') return { content: 'Reviewer rules: block regressions.' };
            if (path === 'action-rules.md') return { content: 'Action rules: ship quickly.' };
            return null;
          }
        };

        const wf = new TestWorkflow(orch, hub);
        const result = await wf.renderFrom(otherPath, { name: 'soundwave-0' }, { role: 'reviewer' });

        assert.ok(result.includes('Reviewer rules: block regressions.'),
          'renderFrom with role override must resolve workflows.reviewer.prompt');
        assert.ok(!result.includes('Action rules: ship quickly.'),
          'renderFrom with role override must not use workflows.action.prompt');
      });

      it('isolates custom prompt cache per role', async function customPromptRoleCacheIsolation() {
        const otherPath = join(tmpDir, 'cache-cross-role.md');
        await writeFile(otherPath, 'Cross-role: {{name}}.');

        const cfg = new Config();
        cfg.merge({
          workflows: {
            action: { prompt: 'action-cache.md' },
            reviewer: { prompt: 'reviewer-cache.md' }
          }
        });
        const orch = createOrchestrator(null, null, cfg);
        orch.repo = 'owner/repo';

        const calls = { action: 0, reviewer: 0 };
        const hub = {
          async read(repo, path) {
            if (path === 'action-cache.md') {
              calls.action++;
              return { content: 'Action cache content.' };
            }
            if (path === 'reviewer-cache.md') {
              calls.reviewer++;
              return { content: 'Reviewer cache content.' };
            }
            return null;
          }
        };

        const wf = new TestWorkflow(orch, hub);
        await wf.renderFrom(otherPath, { name: 'first' }, { role: 'reviewer' });
        await wf.renderFrom(otherPath, { name: 'second' }, { role: 'reviewer' });
        await wf.render({ name: 'optimus-0', repo: 'owner/repo' });
        await wf.render({ name: 'jazz-0', repo: 'owner/repo' });

        assert.equal(calls.reviewer, 1,
          'reviewer custom prompt should be loaded once');
        assert.equal(calls.action, 1,
          'action custom prompt should be loaded once');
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

      it('uses classify remedy before backend fallback remedy', async function classifyRemedyPreferred() {
        const activityCalls = [];
        const orch = createOrchestrator();
        orch.backendRegistry = {
          async oneshot(prompt) {
            if (prompt.includes('Ready to build?')) {
              return JSON.stringify({
                category: 'option_dialog',
                reasoning: 'LLM selected build-menu action',
                confidence: 0.95,
                remedy: 'b'
              });
            }
            return JSON.stringify({
              category: 'working',
              reasoning: 'No interactive dialog visible',
              confidence: 0.9,
              remedy: null
            });
          },
          diagnose(backend, output) {
            if (backend !== 'cursor') return null;
            if (!output.includes('Ready to build?')) return null;
            return {
              category: 'option_dialog',
              reasoning: 'backend fallback would choose propose-changes',
              remedy: ['p']
            };
          }
        };
        orch.activity = function record(name) { activityCalls.push(name); };

        const keysSent = [];
        const { Tmux } = await import('loreli/tmux');
        const origKeys = Tmux.prototype.keys;
        Tmux.prototype.keys = async function patchedKeys(_target, ...keys) {
          keysSent.push(...keys);
        };

        let captures = 0;
        const agent = {
          ...createAgent('optimus-0', 'action'),
          backend: 'cursor',
          paneId: '%91',
          state: 'working',
          async capture() {
            captures++;
            if (captures > 1) return 'planning continued';
            return [
              'Plan',
              'Ready to build?',
              '1. Yes, build locally (b)',
              '2. No, propose changes (p or Esc)'
            ].join('\n');
          }
        };
        const wf = new TestWorkflow(orch, {});

        const originalSetTimeout = globalThis.setTimeout;
        function immediateSetTimeout(callback, _ms, ...args) {
          callback(...args);
          return 0;
        }

        try {
          globalThis.setTimeout = immediateSetTimeout;
          await wf.nudge(agent);
          assert.deepEqual(keysSent, ['b'],
            'classify remedy should be used when classify returns option_dialog');
          assert.deepEqual(activityCalls, ['optimus-0']);
        } finally {
          globalThis.setTimeout = originalSetTimeout;
          Tmux.prototype.keys = origKeys;
        }
      });

      it('overrides non-actionable classify with backend option dialog fallback', async function fallbackOverridesWorkingClassify() {
        const activityCalls = [];
        const orch = createOrchestrator();
        orch.backendRegistry = {
          async oneshot() {
            return JSON.stringify({
              category: 'working',
              reasoning: 'LLM thinks startup is in progress',
              confidence: 0.55,
              remedy: null
            });
          },
          diagnose(backend, output) {
            if (backend !== 'cursor') return null;
            if (!output.includes('Ready to build?')) return null;
            return {
              category: 'option_dialog',
              reasoning: 'ready-to-build dialog requires keypress',
              remedy: ['p']
            };
          }
        };
        orch.activity = function record(name) { activityCalls.push(name); };

        const keysSent = [];
        const { Tmux } = await import('loreli/tmux');
        const origKeys = Tmux.prototype.keys;
        Tmux.prototype.keys = async function patchedKeys(_target, ...keys) {
          keysSent.push(...keys);
        };

        let captures = 0;
        const agent = {
          ...createAgent('optimus-0', 'action'),
          backend: 'cursor',
          paneId: '%92',
          state: 'working',
          async capture() {
            captures++;
            if (captures > 1) return 'planning continued';
            return [
              'Plan',
              'Ready to build?',
              '1. Yes, build locally (b)',
              '2. No, propose changes (p or Esc)'
            ].join('\n');
          }
        };
        const wf = new TestWorkflow(orch, {});

        const originalSetTimeout = globalThis.setTimeout;
        function immediateSetTimeout(callback, _ms, ...args) {
          callback(...args);
          return 0;
        }

        try {
          globalThis.setTimeout = immediateSetTimeout;
          await wf.nudge(agent);
          assert.deepEqual(keysSent, ['p'],
            'backend option dialog fallback should override non-actionable classify');
          assert.deepEqual(activityCalls, ['optimus-0']);
        } finally {
          globalThis.setTimeout = originalSetTimeout;
          Tmux.prototype.keys = origKeys;
        }
      });

      it('nudges backend option dialogs after dispatch', async function nudgesOptionDialog() {
        const activityCalls = [];
        const orch = createOrchestrator();
        orch.backendRegistry = {
          diagnose(backend, output) {
            if (backend !== 'cursor') return null;
            if (!output.includes('Ready to build?')) return null;
            return {
              category: 'option_dialog',
              reasoning: 'cursor plan dialog',
              remedy: ['p']
            };
          }
        };
        orch.activity = function record(name) { activityCalls.push(name); };

        const keysSent = [];
        const { Tmux } = await import('loreli/tmux');
        const origKeys = Tmux.prototype.keys;
        Tmux.prototype.keys = async function patchedKeys(_target, ...keys) {
          keysSent.push(...keys);
        };

        const agent = {
          ...createAgent('optimus-0', 'action'),
          backend: 'cursor',
          paneId: '%88',
          state: 'working',
          async capture() {
            return [
              'Plan',
              'Ready to build?',
              '1. Yes, build locally (b)',
              '2. No, propose changes (p or Esc)'
            ].join('\n');
          }
        };
        const wf = new TestWorkflow(orch, {});

        try {
          await wf.dispatch(agent, { name: 'optimus-0', repo: 'owner/repo' });
          await new Promise(function wait(r) { setTimeout(r, 200); });
          assert.deepEqual(keysSent, ['p']);
          assert.deepEqual(activityCalls, ['optimus-0']);
        } finally {
          Tmux.prototype.keys = origKeys;
        }
      });

      it('keeps polling long enough for delayed option dialogs', async function nudgesDelayedOptionDialog() {
        const activityCalls = [];
        const orch = createOrchestrator();
        orch.backendRegistry = {
          diagnose(backend, output) {
            if (backend !== 'claude') return null;
            if (!output.includes('Do you want to proceed?')) return null;
            return {
              category: 'option_dialog',
              reasoning: 'claude loreli MCP approval',
              remedy: ['2', 'Enter']
            };
          }
        };
        orch.activity = function record(name) { activityCalls.push(name); };

        const keysSent = [];
        const { Tmux } = await import('loreli/tmux');
        const origKeys = Tmux.prototype.keys;
        Tmux.prototype.keys = async function patchedKeys(_target, ...keys) {
          keysSent.push(...keys);
        };

        let captures = 0;
        const agent = {
          ...createAgent('megatron-0', 'action'),
          backend: 'claude',
          paneId: '%89',
          state: 'working',
          async capture() {
            captures++;
            if (captures < 15) return 'still planning';
            if (captures > 15) return 'planning continued';
            return [
              'Do you want to proceed?',
              '1. Yes',
              "2. Yes, and don't ask again for loreli - plan commands in /tmp/workspace",
              '3. No'
            ].join('\n');
          }
        };
        const wf = new TestWorkflow(orch, {});

        const originalSetTimeout = globalThis.setTimeout;
        function immediateSetTimeout(callback, _ms, ...args) {
          callback(...args);
          return 0;
        }

        try {
          globalThis.setTimeout = immediateSetTimeout;
          await wf.nudge(agent);
          assert.ok(captures >= 15, 'should keep polling until late dialog appears');
          assert.deepEqual(keysSent, ['2', 'Enter']);
          assert.deepEqual(activityCalls, ['megatron-0']);
        } finally {
          globalThis.setTimeout = originalSetTimeout;
          Tmux.prototype.keys = origKeys;
        }
      });

      it('retries remedy when option dialog persists', async function retriesPersistentDialog() {
        const activityCalls = [];
        const orch = createOrchestrator();
        orch.backendRegistry = {
          diagnose(backend, output) {
            if (backend !== 'cursor') return null;
            if (!output.includes('Read the complete task instructions')) return null;
            return {
              category: 'option_dialog',
              reasoning: 'cursor initial task gate',
              remedy: ['Enter']
            };
          }
        };
        orch.activity = function record(name) { activityCalls.push(name); };

        const keysSent = [];
        const { Tmux } = await import('loreli/tmux');
        const origKeys = Tmux.prototype.keys;
        Tmux.prototype.keys = async function patchedKeys(_target, ...keys) {
          keysSent.push(...keys);
        };

        let captures = 0;
        const agent = {
          ...createAgent('goku-0', 'action'),
          backend: 'cursor',
          paneId: '%90',
          state: 'working',
          async capture() {
            captures++;
            if (captures <= 2)
              return 'Read the complete task instructions from /tmp/task.md and execute them.';
            return 'Research complete. Drafting plan now.';
          }
        };
        const wf = new TestWorkflow(orch, {});

        const originalSetTimeout = globalThis.setTimeout;
        function immediateSetTimeout(callback, _ms, ...args) {
          callback(...args);
          return 0;
        }

        try {
          globalThis.setTimeout = immediateSetTimeout;
          await wf.nudge(agent);
          assert.deepEqual(keysSent, ['Enter', 'Enter'],
            'should re-apply remedy when the same option dialog remains');
          assert.deepEqual(activityCalls, ['goku-0', 'goku-0']);
        } finally {
          globalThis.setTimeout = originalSetTimeout;
          Tmux.prototype.keys = origKeys;
        }
      });

      it('uses unref timers so background nudge does not pin process', async function nudgeUsesUnrefTimers() {
        const orch = createOrchestrator();
        orch.backendRegistry = {
          diagnose() { return null; }
        };

        let captures = 0;
        const agent = {
          ...createAgent('optimus-0', 'action'),
          backend: 'cursor',
          paneId: '%93',
          state: 'working',
          async capture() {
            captures++;
            if (captures === 1) {
              this.state = 'dormant';
              return 'no dialog detected';
            }
            return 'dormant';
          }
        };
        const wf = new TestWorkflow(orch, {});

        let unrefCalls = 0;
        const originalSetTimeout = globalThis.setTimeout;
        function immediateUnrefSetTimeout(callback, _ms, ...args) {
          callback(...args);
          return {
            unref() { unrefCalls++; }
          };
        }

        try {
          globalThis.setTimeout = immediateUnrefSetTimeout;
          await wf.nudge(agent);
          assert.ok(unrefCalls >= 1,
            'nudge sleep timers should call unref() so they do not keep node:test alive');
        } finally {
          globalThis.setTimeout = originalSetTimeout;
        }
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

  describe('#claimFirstDiscussion', function claimFirstDiscussionSuite() {
    class ClaimTestWorkflow extends Workflow {
      static role = 'action';
      static template = null;
      reactor() { return {}; }
    }

    it('wins when no prior claim exists', async function firstClaim() {
      const posted = [];
      const hub = {
        discussion: async function discussion() {
          return { id: 'D_1', number: 1, comments: [...posted] };
        },
        as: function as() {
          return {
            discussionComment: async function discussionComment(discId, body) {
              posted.push({ id: `c-${posted.length}`, body, author: 'test' });
            }
          };
        }
      };

      const orch = createOrchestrator(null, null);
      const wf = new ClaimTestWorkflow(orch, hub);
      const identity = { name: 'optimus-0' };
      const won = await wf.claimFirstDiscussion('owner/repo', 1, 'D_1', 'review-claim', identity, 'reviewer');
      assert.ok(won, 'should win with no prior claims');
    });

    it('wins re-review after a prior claim from a previous cycle', async function reclaimAfterRevise() {
      const { mark } = await import('loreli/marker');
      const oldClaim = { id: 'c-old', body: mark('review-claim', { agent: 'bumblebee-0' }), author: 'test' };
      const posted = [];
      const hub = {
        discussion: async function discussion() {
          return { id: 'D_1', number: 1, comments: [oldClaim, ...posted] };
        },
        as: function as() {
          return {
            discussionComment: async function discussionComment(discId, body) {
              posted.push({ id: `c-${posted.length}`, body, author: 'test' });
            }
          };
        }
      };

      const orch = createOrchestrator(null, null);
      const wf = new ClaimTestWorkflow(orch, hub);
      const identity = { name: 'optimus-0' };
      const won = await wf.claimFirstDiscussion('owner/repo', 1, 'D_1', 'review-claim', identity, 'reviewer');
      assert.ok(won, 'should win re-review despite prior claim from previous cycle');
    });
  });
});
