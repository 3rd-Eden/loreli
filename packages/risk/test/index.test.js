/**
 * RiskWorkflow tests — assess, verdict, reap, label gate contract.
 *
 * Uses real BackendRegistry.discover() and creates real agent instances.
 * Tests needing GitHub or backends skip when not available.
 *
 * IMPORTANT: Sequential execution required — see orchestrator test header.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Mustache from 'mustache';
import { RiskWorkflow } from '../src/index.js';
import { Orchestrator } from 'loreli/orchestrator';
import { Registry } from 'loreli/identity';
import { Config } from 'loreli/config';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { mark } from 'loreli/marker';
import {
  createAgent, skipWithoutBackends,
  resetTestSession, killTestSession
} from 'loreli/test-utils';

/**
 * Wraps a minimal hub stub to support the optimistic claim protocol.
 * Tracks comments posted via hub.as().comment() and merges them into
 * hub.comments() results so claimFirst() can verify its own marker.
 *
 * @param {object} base - The original hub stub.
 * @returns {object} Augmented hub stub.
 */
function claimAware(base) {
  const posted = new Map();
  return {
    ...base,
    comments: async function comments(repo, number) {
      const existing = typeof base.comments === 'function'
        ? await base.comments(repo, number)
        : [];
      const posts = posted.get(number) ?? [];
      return [...(Array.isArray(existing) ? existing : []), ...posts];
    },
    as: function as() {
      return {
        comment: async function comment(repo, number, body) {
          if (!posted.has(number)) posted.set(number, []);
          posted.get(number).push({ body, author: 'test' });
        }
      };
    }
  };
}

describe('RiskWorkflow', { concurrency: 1 }, function riskSuite() {
  let tmpDir;
  let registry;
  let storage;
  let backends;
  let config;

  after(async function suiteTeardown() {
    await killTestSession();
  });

  beforeEach(async function setup() {
    await resetTestSession();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-risk-'));
    registry = new Registry();
    storage = new Storage({ home: tmpDir });
    backends = new BackendRegistry();
    config = new Config();
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  // ── Workflow Contract ─────────────────────────────────

  describe('Workflow contract', function contractSuite() {
    it('has static role set to risk', function hasRole() {
      assert.equal(RiskWorkflow.role, 'risk');
    });

    it('has static template pointing to risk.md', function hasTemplate() {
      assert.ok(RiskWorkflow.template.endsWith('risk.md'));
    });

    it('renders template with stats, files, and structural sections', async function rendersTemplate() {
      const template = await readFile(RiskWorkflow.template, 'utf8');
      const rendered = Mustache.render(template, {
        objective: 'Add caching layer',
        issue: 'Implement TTL-based caching for API responses',
        number: 42,
        title: 'feat: add caching',
        head: 'agent-1/issue-5',
        base: 'main',
        author: 'agent-1',
        authorProvider: 'openai',
        stats: { total: 3, additions: 120, deletions: 5 },
        files: [
          { filename: 'src/cache.js', status: 'added', additions: 100, deletions: 0 },
          { filename: 'test/cache.test.js', status: 'added', additions: 15, deletions: 0 },
          { filename: 'README.md', status: 'modified', additions: 5, deletions: 5 }
        ],
        diff: '+ new cache code'
      });

      assert.ok(rendered.includes('3 files changed'), 'should render stats.total');
      assert.ok(rendered.includes('+120'), 'should render stats.additions');
      assert.ok(rendered.includes('Step 0'), 'should include evidence sufficiency step');
      assert.ok(rendered.includes('Step 1'), 'should include categorize files step');
      assert.ok(rendered.includes('Step 2'), 'should include evaluate criteria step');
      assert.ok(rendered.includes('Test Coverage Gap'), 'should include test coverage gap criterion');
      assert.ok(rendered.includes('Hard Escalation Triggers'), 'should include hard escalation triggers');
      assert.ok(rendered.includes('Escalation Triggers Fired'), 'should include escalation triggers output section');
      assert.ok(rendered.includes('src/cache.js'), 'should render file list');
      assert.ok(rendered.includes('Add caching layer'), 'should render objective');
    });

    it('reactor returns assess, verdict, risk-reap handlers', function reactorHandlers() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      const workflow = new RiskWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers.assess, 'should have assess handler');
      assert.ok(handlers.verdict, 'should have verdict handler');
      assert.ok(handlers['risk-reap'], 'should have risk-reap handler');
    });

    it('agents() filters to risk agents only', async function filtersAgents(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const action = await createAgent(backends, registry, 'action', 'openai');
      const risk = await createAgent(backends, registry, 'risk', 'anthropic');
      await orch.spawn(action);
      await orch.spawn(risk);

      const workflow = new RiskWorkflow(orch, null);
      const agents = workflow.agents();
      assert.equal(agents.length, 1);
      assert.equal(agents[0].role, 'risk');

      await orch.kill(action.identity.name);
      await orch.kill(risk.identity.name);
    });
  });

  // ── Helpers ───────────────────────────────────────────

  describe('#closesIssue', function closesIssueSuite() {
    it('extracts issue number from "Closes #N"', function closesN() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      const workflow = new RiskWorkflow(orch, null);

      assert.equal(workflow.closesIssue('Closes #42'), 42);
      assert.equal(workflow.closesIssue('Fixes #7'), 7);
      assert.equal(workflow.closesIssue('Resolves #100'), 100);
    });

    it('returns null for bodies without closing keywords', function noClose() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      const workflow = new RiskWorkflow(orch, null);

      assert.equal(workflow.closesIssue('Just a regular PR'), null);
      assert.equal(workflow.closesIssue(''), null);
      assert.equal(workflow.closesIssue(null), null);
    });
  });

  describe('#objective', function objectiveSuite() {
    it('resolves objective from parent issue with sub-issue linkage', async function resolvesObjective() {
      const parentBody = `${mark('parent', { objective: 'Implement authentication' })}\nParent tracking issue`;

      const hub = {
        issues: async () => [{ number: 10, body: parentBody, labels: [{ name: 'loreli:parent' }] }],
        subs: async () => [{ number: 5 }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      const obj = await workflow.objective('owner/repo', 5);
      assert.equal(obj, 'Implement authentication');
    });

    it('returns fallback when no parent issue found', async function fallback() {
      const hub = {
        issues: async () => [],
        subs: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      const obj = await workflow.objective('owner/repo', 99);
      assert.equal(obj, 'Planning objective');
    });
  });

  // ── Assess ───────────────────────────────────────────

  describe('#assess', function assessSuite() {
    it('dispatches risk agent for new PRs from action agents', async function assessDispatches(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');
      const risk = await createAgent(backends, registry, 'risk', 'anthropic');

      const hub = claimAware({
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: 'Closes #1', labels: [] }],
        files: async () => [{ filename: 'test.js', status: 'added', additions: 10, deletions: 0 }],
        diff: async () => '+ added line',
        issue: async () => ({ body: 'Fix the bug' }),
        issues: async () => [],
        subs: async () => []
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);
      await orch.spawn(risk);

      const workflow = new RiskWorkflow(orch, hub);
      const dispatched = await workflow.assess('owner/repo');

      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].pr, 42);
      assert.ok(workflow._assessing.has(42), 'PR should be in _assessing map');

      // Clean up
      await orch.kill(action.identity.name);
      await orch.kill(risk.identity.name);
    });

    it('skips PRs that already have a risk label', async function assessSkipsLabeled(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');

      const hub = {
        pulls: async () => [{
          number: 42,
          head: `${action.identity.name}/issue-1`,
          base: 'main', title: 'Test PR', body: '',
          labels: [{ name: 'loreli:low-risk' }]
        }],
        files: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);

      const workflow = new RiskWorkflow(orch, hub);
      const dispatched = await workflow.assess('owner/repo');

      assert.equal(dispatched.length, 0, 'should not dispatch for already-labeled PRs');

      await orch.kill(action.identity.name);
    });

    it('skips PRs already being assessed', async function assessSkipsInFlight(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');

      const hub = {
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: '', labels: [] }],
        files: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);

      const workflow = new RiskWorkflow(orch, hub);
      // Simulate an in-flight assessment
      workflow._assessing.set(42, { riskAgent: 'fake-agent', dispatchedAt: Date.now() });

      const dispatched = await workflow.assess('owner/repo');
      assert.equal(dispatched.length, 0, 'should not re-dispatch for PRs being assessed');

      await orch.kill(action.identity.name);
    });

    it('skips PRs already assessed', async function assessSkipsCompleted(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');

      const hub = {
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: '', labels: [] }],
        files: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessed.add(42);

      const dispatched = await workflow.assess('owner/repo');
      assert.equal(dispatched.length, 0, 'should not re-dispatch for already-assessed PRs');

      await orch.kill(action.identity.name);
    });

    it('is a no-op when workflows.risk.skip is true', async function assessSkipsDisabled(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');

      const hub = {
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: '', labels: [] }],
        files: async () => []
      };

      const skipConfig = new Config();
      skipConfig.merge({ workflows: { risk: { skip: true } } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: skipConfig
      });

      await orch.spawn(action);

      const workflow = new RiskWorkflow(orch, hub);
      const dispatched = await workflow.assess('owner/repo');
      assert.equal(dispatched.length, 0, 'should return empty when risk assessment disabled');

      await orch.kill(action.identity.name);
    });

    it('skips PR when no risk agent available (scale handles spawning)', async function assessNoRiskAgent(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const action = await createAgent(backends, registry, 'action', 'openai');

      const hub = claimAware({
        pulls: async () => [{ number: 42, head: `${action.identity.name}/issue-1`, base: 'main', title: 'Test PR', body: '', labels: [] }],
        files: async () => []
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(action);

      const workflow = new RiskWorkflow(orch, hub);
      const dispatched = await workflow.assess('owner/repo');
      assert.equal(dispatched.length, 0, 'should return empty when no risk agent exists');
      assert.ok(!workflow._assessing.has(42), 'PR should NOT be in _assessing — no claim posted');

      await orch.kill(action.identity.name);
    });
  });

  // ── Verdict ──────────────────────────────────────────

  describe('#verdict', function verdictSuite() {
    it('detects LOW verdict and marks PR assessed', async function verdictLow(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const riskBody = `${mark('risk', { level: 'LOW' })}\nThis PR looks safe.`;
      const hub = {
        comments: async () => [{ body: riskBody }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(42, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() });

      const results = await workflow.verdict('owner/repo');

      assert.equal(results.length, 1);
      assert.equal(results[0].pr, 42);
      assert.equal(results[0].level, 'LOW');
      assert.ok(workflow._assessed.has(42), 'PR should be in _assessed');
      assert.ok(!workflow._assessing.has(42), 'PR should be removed from _assessing');
    });

    it('detects MEDIUM verdict', async function verdictMedium(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const riskBody = `${mark('risk', { level: 'MEDIUM' })}\nSome concerns.`;
      const hub = {
        comments: async () => [{ body: riskBody }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(55, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() });

      const results = await workflow.verdict('owner/repo');

      assert.equal(results.length, 1);
      assert.equal(results[0].level, 'MEDIUM');
      assert.ok(workflow._assessed.has(55));
    });

    it('detects CRITICAL verdict', async function verdictCritical(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const riskBody = `${mark('risk', { level: 'CRITICAL' })}\nDangerous changes!`;
      const hub = {
        comments: async () => [{ body: riskBody }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(77, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() });

      const results = await workflow.verdict('owner/repo');

      assert.equal(results.length, 1);
      assert.equal(results[0].level, 'CRITICAL');
      assert.ok(workflow._assessed.has(77));
    });

    it('times out stale assessments', async function verdictTimeout(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const hub = {
        comments: async () => []
      };

      const stallConfig = new Config();
      stallConfig.merge({ timeouts: { stall: 200 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: stallConfig
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      // Dispatch time far in the past — exceeds stall timeout
      workflow._assessing.set(42, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() - 1000 });

      const results = await workflow.verdict('owner/repo');

      assert.equal(results.length, 1);
      assert.equal(results[0].level, 'TIMEOUT');
      assert.ok(workflow._assessed.has(42), 'PR should be marked assessed after timeout');
      assert.ok(!workflow._assessing.has(42), 'PR should be removed from _assessing');
    });

    it('is a no-op when no assessments in flight', async function verdictEmpty() {
      const hub = { comments: async () => [] };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      const results = await workflow.verdict('owner/repo');
      assert.equal(results.length, 0);
    });

    it('skips assessments where no risk comment exists yet', async function verdictWaits(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const hub = {
        comments: async () => [{ body: 'Just a regular comment' }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(42, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() });

      const results = await workflow.verdict('owner/repo');

      assert.equal(results.length, 0, 'should wait — no risk comment yet');
      assert.ok(workflow._assessing.has(42), 'PR should still be in _assessing');

      await orch.kill(riskAgent.identity.name);
    });
  });

  // ── Hydrate ──────────────────────────────────────────

  describe('#hydrate', function hydrateSuite() {
    it('populates _assessed from PRs with risk labels', async function hydrateAssessed() {
      const hub = {
        pulls: async () => [{
          number: 10, head: 'agent/issue-1', labels: [{ name: 'loreli:low-risk' }]
        }, {
          number: 20, head: 'agent/issue-2', labels: [{ name: 'loreli:medium-risk' }]
        }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._assessed.has(10), 'PR #10 with low-risk label should be assessed');
      assert.ok(workflow._assessed.has(20), 'PR #20 with medium-risk label should be assessed');
      assert.equal(workflow._assessing.size, 0, 'nothing should be assessing');
    });

    it('populates _assessing from risk-claim markers without verdict', async function hydrateAssessing() {
      const hub = claimAware({
        pulls: async () => [{
          number: 42, head: 'agent/issue-1', labels: []
        }],
        comments: async () => [{
          body: `${mark('risk-claim', { agent: 'risk-bot' })}`,
          created: new Date().toISOString()
        }]
      });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._assessing.has(42), 'PR #42 with risk-claim should be assessing');
      assert.equal(workflow._assessing.get(42).riskAgent, 'risk-bot');
    });

    it('moves to _assessed when risk-claim has a verdict comment', async function hydrateVerdict() {
      const hub = {
        pulls: async () => [{
          number: 42, head: 'agent/issue-1', labels: []
        }],
        comments: async () => [
          { body: `${mark('risk-claim', { agent: 'risk-bot' })}`, created: new Date().toISOString() },
          { body: `${mark('risk', { level: 'LOW' })}` }
        ]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._assessed.has(42), 'PR with verdict should be assessed');
      assert.ok(!workflow._assessing.has(42), 'PR with verdict should not be assessing');
    });

    it('skips PRs already tracked locally', async function hydrateSkipsKnown() {
      const hub = {
        pulls: async () => [{
          number: 42, head: 'agent/issue-1', labels: []
        }],
        comments: async () => []
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessed.add(42);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._assessed.has(42), 'PR should remain assessed');
      assert.ok(!workflow._assessing.has(42), 'should not be moved to assessing');
    });

    it('includes hydrate in reactor handler map', function reactorHasHydrate() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      const workflow = new RiskWorkflow(orch, null);
      const handlers = workflow.reactor();
      assert.ok(handlers['risk-hydrate'], 'should have risk-hydrate handler');
      assert.equal(typeof handlers['risk-hydrate'], 'function');
    });
  });

  // ── Reap ─────────────────────────────────────────────

  describe('#reap', function reapSuite() {
    it('clears assessments and applies risk-unassessed label when risk agent is gone', async function reapClearsGone() {
      const labeled = [];
      const ensured = [];
      const hub = {
        ensure: async function ensure(repo, defs) { ensured.push(...defs); },
        label: async function label(repo, number, labels) { labeled.push({ number, labels }); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(42, { riskAgent: 'dead-agent-0', dispatchedAt: Date.now() });

      await workflow.reap('owner/repo');

      assert.ok(!workflow._assessing.has(42), 'PR should be cleared from _assessing');
      assert.ok(workflow._assessed.has(42), 'PR should be in _assessed so review proceeds');
      assert.equal(labeled.length, 1, 'should apply a label');
      assert.deepEqual(labeled[0].labels, ['loreli:risk-unassessed'], 'should apply risk-unassessed fail-safe');
      assert.equal(labeled[0].number, 42, 'should label the correct PR');
      assert.equal(ensured.length, 1, 'should ensure the label exists');
    });

    it('handles label application failure gracefully in reap', async function reapLabelFailure() {
      const hub = {
        ensure: async function ensure() { throw new Error('API error'); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(99, { riskAgent: 'dead-agent-0', dispatchedAt: Date.now() });

      // Should not throw — label failure is best-effort
      await workflow.reap('owner/repo');

      assert.ok(!workflow._assessing.has(99), 'PR should still be cleared');
      assert.ok(workflow._assessed.has(99), 'PR should still be marked assessed');
    });

    it('keeps assessments when risk agent is still alive', async function reapKeepsAlive(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const hub = {};
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(42, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() });

      await workflow.reap('owner/repo');

      assert.ok(workflow._assessing.has(42), 'PR should remain in _assessing — agent still alive');
      assert.ok(!workflow._assessed.has(42), 'PR should not be marked assessed yet');

      await orch.kill(riskAgent.identity.name);
    });

    it('never applies low-risk label on reap', async function reapNeverLowRisk() {
      const labeled = [];
      const hub = {
        ensure: async function ensure() {},
        label: async function label(repo, number, labels) { labeled.push({ number, labels }); }
      };
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(42, { riskAgent: 'dead-agent-0', dispatchedAt: Date.now() });

      await workflow.reap('owner/repo');

      for (const entry of labeled) {
        assert.ok(
          !entry.labels.includes('loreli:low-risk'),
          'reap must never apply loreli:low-risk — fail-safe requires risk-unassessed'
        );
      }
    });
  });

  // ── Fail-Safe Behavior ────────────────────────────────

  describe('Fail-safe (no low-risk on failure)', function failSafeSuite() {
    it('verdict timeout applies risk-unassessed, not low-risk', async function timeoutFailSafe(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const riskAgent = await createAgent(backends, registry, 'risk', 'anthropic');

      const labeled = [];
      const hub = {
        comments: async () => [],
        ensure: async function ensure() {},
        label: async function label(repo, number, labels) { labeled.push({ number, labels }); }
      };

      const stallConfig = new Config();
      stallConfig.merge({ timeouts: { stall: 200 } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config: stallConfig
      });

      await orch.spawn(riskAgent);

      const workflow = new RiskWorkflow(orch, hub);
      workflow._assessing.set(42, { riskAgent: riskAgent.identity.name, dispatchedAt: Date.now() - 1000 });

      await workflow.verdict('owner/repo');

      assert.equal(labeled.length, 1, 'should apply exactly one label');
      assert.deepEqual(labeled[0].labels, ['loreli:risk-unassessed'], 'timeout must apply risk-unassessed');

      for (const entry of labeled) {
        assert.ok(
          !entry.labels.includes('loreli:low-risk'),
          'timeout must never apply loreli:low-risk'
        );
      }
    });

    it('hydrate recognizes risk-unassessed as assessed', async function hydrateUnassessed() {
      const hub = {
        pulls: async () => [{
          number: 42, head: 'agent/issue-1', labels: [{ name: 'loreli:risk-unassessed' }]
        }]
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const workflow = new RiskWorkflow(orch, hub);
      await workflow.hydrate('owner/repo');

      assert.ok(workflow._assessed.has(42), 'PR with risk-unassessed label should be assessed');
      assert.ok(!workflow._assessing.has(42), 'should not be in assessing');
    });

    it('demand excludes PRs with risk-unassessed label', async function demandUnassessed() {
      const prs = [
        { number: 1, labels: [], head: 'a/1' },
        { number: 2, labels: [{ name: 'loreli:risk-unassessed' }], head: 'a/2' }
      ];

      const hub = {
        pulls: async function pulls() { return prs; }
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });
      orch.cfg = config;

      const workflow = new RiskWorkflow(orch, hub);
      const signal = await workflow.demand('owner/repo');
      assert.equal(signal.workload, 1, 'risk-unassessed PRs should not count as workload');
    });
  });
});
