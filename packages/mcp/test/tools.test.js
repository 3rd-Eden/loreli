/**
 * Direct tool handler tests — calls tool exec() with real dependencies.
 *
 * Uses real BackendRegistry.discover() to find CLI backends on PATH
 * and creates real agent instances. No stubs, no mocks.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Orchestrator } from 'loreli/orchestrator';
import { PlannerWorkflow } from 'loreli/planner';
import { ActionWorkflow } from 'loreli/action';
import { ReviewWorkflow } from 'loreli/review';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { pathFor } from 'loreli/workspace';
import { Config } from 'loreli/config';
import { has as hasMarker } from 'loreli/marker';
import {
  createHub, createAgent, skipWithoutBackends, resetTestSession, killTestSession,
  Cleanup, TEST_REPO, skipWithoutToken, skipWithoutTestRepo,
  testIdentity, ensureTestLabels
} from './helpers.js';

const run = promisify(execFile);

/**
 * Run a git command in a repository directory.
 *
 * @param {string} cwd - Repository path.
 * @param {string[]} args - Git args.
 * @returns {Promise<void>}
 */
async function git(cwd, args) {
  await run('git', ['-C', cwd, ...args]);
}

/**
 * Create a minimal git repository with one commit and a named branch.
 *
 * @param {string} cwd - Repository path.
 * @param {string} branch - Branch name to check out.
 * @returns {Promise<void>}
 */
async function initRepo(cwd, branch) {
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Loreli Test']);
  await git(cwd, ['config', 'user.email', 'loreli-test@example.com']);
  await run('sh', ['-lc', 'echo test > README.md'], { cwd });
  await git(cwd, ['add', 'README.md']);
  await git(cwd, ['commit', '-m', 'test: seed repo']);
  await git(cwd, ['checkout', '-B', branch]);
}

describe('tool handlers (direct exec)', function directToolExec() {
  let tools;
  let registry;
  let backends;

  before(async function loadTools() {
    await killTestSession();
    const { allTools } = await import('../src/tools/index.js');
    tools = allTools();
    registry = new Registry();
    backends = new BackendRegistry();
  });

  after(async function suiteTeardown() {
    await killTestSession();
  });

  // ── Agent lifecycle tools ──────────────────────────────

  describe('#agents (action=list)', function listAgentsTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-la-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('returns formatted table when agents are registered', async function listWithAgents(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch };
      const result = await tools.agents.exec({ action: 'list' }, ctx);
      assert.ok(result.content[0].text.includes(agent.identity.name));
      assert.ok(result.content[0].text.includes('action'));
      assert.ok(result.content[0].text.includes('spawned'));

      await orch.kill(agent.identity.name);
    });

    it('includes terminal output per agent (default 40 lines)', async function listWithCapture(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch };
      const result = await tools.agents.exec({ action: 'list' }, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Terminal:'), 'should include terminal output section');

      await orch.kill(agent.identity.name);
    });

    it('respects custom lines parameter for terminal capture', async function listCustomLines(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch };
      const result = await tools.agents.exec({ action: 'list', lines: 5 }, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Terminal:'), 'should include terminal output with custom lines');

      await orch.kill(agent.identity.name);
    });
  });

  describe('#agents (action=check)', function healthCheckTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-hc-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('returns health for a specific agent', async function healthSpecific(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch };
      const result = await tools.agents.exec({ action: 'check', name: agent.identity.name }, ctx);
      const parsed = JSON.parse(result.content[0].text);
      assert.equal(parsed.name, agent.identity.name);
      assert.equal(parsed.alive, true);
      assert.equal(parsed.role, 'reviewer');

      await orch.kill(agent.identity.name);
    });

    it('returns health for all agents', async function healthAll(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const a1 = await createAgent(backends, registry, 'action', 'openai');
      const a2 = await createAgent(backends, registry, 'reviewer', 'anthropic');
      await orch.spawn(a1);
      await orch.spawn(a2);

      const ctx = { orchestrator: orch };
      const result = await tools.agents.exec({ action: 'check' }, ctx);
      const parsed = JSON.parse(result.content[0].text);
      assert.ok(Array.isArray(parsed));
      assert.equal(parsed.length, 2);

      await orch.kill(a1.identity.name);
      await orch.kill(a2.identity.name);
    });
  });

  describe('#stop (action=shutdown)', function shutdownTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-sd-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('shuts down an agent and updates storage', async function shutdownUpdates(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const config = new Config();
      config.merge({ timeouts: { shutdown: 5000, poll: 500 } });
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const sid = `shutdown-test-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, agent.identity.name, { identity: { name: agent.identity.name }, state: 'spawned' });

      const ctx = { orchestrator: orch, storage, sessionId: sid };
      const result = await tools.stop.exec({ action: 'shutdown', name: agent.identity.name }, ctx);
      assert.ok(result.content[0].text.includes('shut down'));

      const loaded = await storage.load(sid, agent.identity.name);
      assert.equal(loaded.state, 'dormant');
    });
  });

  describe('#stop (action=kill)', function forceKillTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-fk-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('force kills an agent and updates storage', async function forceKillUpdates(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action', 'anthropic');
      await orch.spawn(agent);

      const sid = `kill-test-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, agent.identity.name, { identity: { name: agent.identity.name }, state: 'spawned' });

      const ctx = { orchestrator: orch, storage, sessionId: sid };
      const result = await tools.stop.exec({ action: 'kill', name: agent.identity.name }, ctx);
      assert.ok(result.content[0].text.includes('force killed'));

      const loaded = await storage.load(sid, agent.identity.name);
      assert.equal(loaded.state, 'dormant');
    });
  });

  // ── Halt (Full System Stop) ───────────────────────────

  describe('#stop (action=halt)', function haltTool() {
    it('halts orchestrator and returns summary', async function haltReturnsSummary() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage: new Storage({ home: tmpdir() })
      });

      orch.watch('owner/repo');
      orch.monitor();

      const ctx = { orchestrator: orch };
      const result = await tools.stop.exec({ action: 'halt' }, ctx);
      const text = result.content[0].text;

      assert.ok(text.includes('System halted'), 'should confirm halt');
      assert.ok(text.includes('Reactor loop stopped'), 'should mention reactor');
      assert.ok(text.includes('Stall monitor stopped'), 'should mention monitor');
      assert.equal(orch._watchHandle, null);
      assert.equal(orch._monitorHandle, null);
    });

    it('does not require a name parameter', async function haltNoName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage: new Storage({ home: tmpdir() })
      });

      const ctx = { orchestrator: orch };
      const result = await tools.stop.exec({ action: 'halt' }, ctx);
      assert.ok(!result.isError, 'halt without name should succeed');
      assert.ok(result.content[0].text.includes('System halted'));
    });

    it('reports killed agents in summary', async function haltReportsAgents(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage: new Storage({ home: tmpdir() })
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch };
      const result = await tools.stop.exec({ action: 'halt' }, ctx);
      const text = result.content[0].text;

      assert.ok(text.includes('Killed 1 agent(s)'), 'should report killed count');
      assert.ok(text.includes(agent.identity.name), 'should include agent name');
    });

    it('reports no agents when none are running', async function haltNoAgents() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage: new Storage({ home: tmpdir() })
      });

      const ctx = { orchestrator: orch };
      const result = await tools.stop.exec({ action: 'halt' }, ctx);
      assert.ok(result.content[0].text.includes('No agents were running'));
    });
  });

  // ── Status tools ───────────────────────────────────────

  describe('#team_status', function teamStatusTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-ts-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('shows agent states in dashboard', async function showsAgentStates(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'planner');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch, hub: null, storage, repo: 'owner/repo' };
      const result = await tools.team_status.exec({}, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Agents: 1'));
      assert.ok(text.includes(agent.identity.name));
      assert.ok(text.includes('planner'));

      await orch.kill(agent.identity.name);
    });

    it('includes terminal output per agent (20 lines)', async function statusWithCapture(t) {
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const ctx = { orchestrator: orch, hub: null, storage, repo: 'owner/repo' };
      const result = await tools.team_status.exec({}, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Terminal:'), 'should include terminal output section');

      await orch.kill(agent.identity.name);
    });

    it('shows HITL PRs from GitHub labels and markers', async function teamStatusGated() {
      const { mark } = await import('loreli/marker');
      const hitlMarker = mark('hitl');

      const hub = {
        pulls: async () => [{
          number: 99,
          head: 'opt-0/issue-5',
          base: 'main',
          title: 'Fix the widget',
          labels: [{ name: 'loreli:needs-attention' }],
          requested_reviewers: [{ login: 'alice' }]
        }],
        comments: async () => [{
          body: `${hitlMarker}\nHuman review required`,
          created: new Date(Date.now() - 120000).toISOString()
        }],
        issues: async () => [],
        reviews: async () => [],
        rates: () => ({ remaining: null, limit: null, ratio: null, reset: null })
      };

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const ctx = { orchestrator: orch, hub, storage, repo: 'owner/repo' };
      const result = await tools.team_status.exec({}, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Awaiting human review'), 'should show HITL section');
      assert.ok(text.includes('PR #99'), 'should show PR number');
      assert.ok(text.includes('alice'), 'should show reviewer name');
    });

    it('shows GitHub issue and PR counts (real GitHub)', async function showsGithubData(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const ctx = { orchestrator: orch, hub, storage, repo: TEST_REPO };
      const result = await tools.team_status.exec({ repo: TEST_REPO }, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Team Status'));
      assert.ok(text.includes(TEST_REPO));
    });

    it('shows rate limit info when hub.rates() is available (real GitHub)', async function showsRateLimit(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await hub.labels(TEST_REPO);

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const ctx = { orchestrator: orch, hub, storage, repo: TEST_REPO };
      const result = await tools.team_status.exec({ repo: TEST_REPO }, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('Rate limit'));
    });

    it('returns error when repo is requested but hub is not initialized', async function noHubWithRepo() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const ctx = { orchestrator: orch, hub: null, storage };
      const result = await tools.team_status.exec({ repo: 'owner/repo' }, ctx);
      assert.equal(result.isError, true, 'should return an error when hub is null');
      assert.ok(result.content[0].text.includes('start'),
        'should tell the user to run start first');
    });
  });

  // ── Gate tool ──────────────────────────────────────────

  describe('#hitl', function hitlTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-gt-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('resolves repo from config fallback when repo arg is omitted', async function gateConfigRepoFallback() {
      const config = {
        get(path) {
          if (path === 'repo') return 'owner/repo';
          if (path === 'reviewers') return [];
          return undefined;
        }
      };

      const ctx = {
        config,
        hub: null,
        review: null,
        storage,
        sessionId: null
      };

      const result = await tools.hitl.exec({ pr: 1 }, ctx);
      assert.equal(result.isError, undefined);
      assert.ok(result.content[0].text.includes('No reviewers'));
      assert.equal(ctx.repo, 'owner/repo');
    });

    it('returns no-op for auto merge when no reviewers (real GitHub)', async function gateAutoMerge(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const ctx = { orchestrator: orch, review: new ReviewWorkflow(orch, hub), config: null, hub, storage, sessionId: null };
      const result = await tools.hitl.exec({ repo: TEST_REPO, pr: 1 }, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('auto') || text.includes('No reviewers'));
    });

    it('persists gate state to storage (real GitHub)', async function gateStorage(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const rawHub = createHub();
      const sh = rawHub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(rawHub, TEST_REPO);

      const branchName = `gate-persist-${Date.now()}`;
      const repoInfo = await rawHub.repo(TEST_REPO);
      await rawHub.fork(TEST_REPO, { name: branchName });
      await sh.write(TEST_REPO, `test-artifacts/gate-persist-${Date.now()}.md`, {
        content: 'gate persist test',
        message: 'test: gate persist file',
        branch: branchName
      });
      const pr = await sh.propose(TEST_REPO, {
        title: `Gate persist test ${Date.now()}`,
        body: 'Integration test PR for gate',
        head: branchName,
        base: repoInfo.default_branch
      });
      cleanup.prs.push(pr.number);
      cleanup.branches.push(branchName);

      const config = new Config();
      config.merge({ reviewers: ['test-reviewer'] });

      const orch = new Orchestrator({
        hub: rawHub, identityRegistry: registry,
        backendRegistry: backends, storage, config
      });

      const agent = await createAgent(backends, registry, 'action');
      await orch.spawn(agent);

      const sid = `gate-persist-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, agent.identity.name, {
        identity: { name: agent.identity.name },
        state: 'working'
      });

      const ctx = { orchestrator: orch, review: new ReviewWorkflow(orch, rawHub), config, hub: rawHub, storage, sessionId: sid };
      try {
        const result = await tools.hitl.exec({ repo: TEST_REPO, pr: pr.number }, ctx);
        assert.ok(result.content[0].text.includes('Human In The Loop') || result.content[0].text.includes('Reviewers'));

        const loaded = await storage.load(sid, agent.identity.name);
        assert.equal(loaded.state, 'awaiting_hitl');
        assert.ok(loaded.hitlAt);
      } catch (err) {
        assert.ok(
          err.message.includes('Review cannot be requested') ||
          err.message.includes('Reviews may only be requested from collaborators') ||
          err.message.includes('client identity') ||
          err.message.includes('Not Found'),
          `Unexpected HITL error: ${err.message}`
        );
      }

      await cleanup.flush();
    });
  });

  // ── Planning tools ─────────────────────────────────────

  describe('#start_planning', function startPlanningTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-sp-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('returns error when hub not initialized', async function noHub() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { hub: null, orchestrator: orch, planner: new PlannerWorkflow(orch, null) };
      const result = await tools.start_planning.exec({ repo: 'owner/repo', objective: 'test' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('start'));
    });

    it('resolves repo from config fallback when repo arg is omitted', async function planningConfigRepoFallback() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = {
        hub: null,
        orchestrator: orch,
        planner: new PlannerWorkflow(orch, null),
        config: { get(path) { return path === 'repo' ? 'owner/repo' : undefined; } }
      };

      const result = await tools.start_planning.exec({ objective: 'test' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('start'));
      assert.equal(ctx.repo, 'owner/repo');
    });

    it('throws when no planners available (real GitHub)', async function noPlanners(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { hub, orchestrator: orch, planner: new PlannerWorkflow(orch, hub), categoryId: null };
      await assert.rejects(
        () => tools.start_planning.exec({ repo: TEST_REPO, objective: 'test' }, ctx),
        { message: /No planner/ }
      );
    });

    it('dispatches to planner agents (real GitHub)', async function dispatchPlanner(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(agent);

      const ctx = { hub, orchestrator: orch, planner: new PlannerWorkflow(orch, hub), categoryId: null };
      const result = await tools.start_planning.exec({ repo: TEST_REPO, objective: 'Add auth' }, ctx);
      assert.ok(result.content[0].text.includes('Planning initiated'));
      assert.ok(result.content[0].text.includes('Add auth'));

      await orch.kill(agent.identity.name);
    });
  });

  // ── Work tools ─────────────────────────────────────────

  describe('#start_work', function startWorkTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-sw-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('returns error when hub not initialized', async function noHub() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { hub: null, orchestrator: orch, action: new ActionWorkflow(orch, null) };
      const result = await tools.start_work.exec({ repo: 'owner/repo' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('start'));
    });

    it('resolves repo from config fallback when repo arg is omitted', async function workConfigRepoFallback() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = {
        hub: null,
        orchestrator: orch,
        action: new ActionWorkflow(orch, null),
        config: { get(path) { return path === 'repo' ? 'owner/repo' : undefined; } }
      };

      const result = await tools.start_work.exec({}, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('start'));
      assert.equal(ctx.repo, 'owner/repo');
    });

    it('throws when no action agents (real GitHub)', async function noActions(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { hub, orchestrator: orch, action: new ActionWorkflow(orch, hub) };
      await assert.rejects(
        () => tools.start_work.exec({ repo: TEST_REPO }, ctx),
        { message: /No action/ }
      );
    });
  });

  // ── Escalate and Propose tests removed ──────────────────
  // These tools have been consolidated into the `plan` agent tool.
  // See #plan (agent tool) test suite above for coverage.

  // ── Watch tool ─────────────────────────────────────────

  describe('#watch', function watchTool() {
    it('resolves repo from config fallback when repo arg is omitted', async function watchConfigRepoFallback() {
      const ctx = {
        hub: { async comments() { return []; } },
        config: { get(path) { return path === 'repo' ? 'owner/repo' : undefined; } },
        identityRegistry: { active() { return []; } },
        action: null
      };

      const result = await tools.watch.exec(
        { pr: 1, since: new Date().toISOString() },
        ctx
      );

      assert.equal(result.isError, undefined);
      assert.equal(ctx.repo, 'owner/repo');
      const parsed = JSON.parse(result.content[0].text);
      assert.equal(parsed.status, 'waiting');
    });

    it('returns an explicit error when no repo arg and no repo fallback exist', async function watchMissingRepo() {
      const ctx = {
        hub: { async comments() { return []; } },
        config: { get() { return undefined; } },
        identityRegistry: { active() { return []; } },
        action: null
      };

      const result = await tools.watch.exec(
        { pr: 1, since: new Date().toISOString() },
        ctx
      );

      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('No repository configured'));
    });

    it('returns feedback when human comments exist (real GitHub)', async function watchFeedback(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await ensureTestLabels(hub, TEST_REPO);
      const sh = hub.as(testIdentity(), 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `watch-test-${Date.now()}`,
        body: 'Watch integration test'
      });
      cleanup.issues.push(issue.number);

      const since = new Date(Date.now() - 60000).toISOString();
      await sh.comment(TEST_REPO, issue.number, 'Fix the naming please');

      const orch = { agents: new Map(), cfg: null };
      const ctx = { hub, identityRegistry: registry, orchestrator: orch, action: null };
      const result = await tools.watch.exec(
        { repo: TEST_REPO, pr: issue.number, since },
        ctx
      );
      const parsed = JSON.parse(result.content[0].text);
      assert.ok(parsed.status === 'feedback' || parsed.status === 'waiting');

      await cleanup.flush();
    });

    it('filters agent comments by body signature, not by author login (real GitHub)', async function watchFiltersAgentComments(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();

      // Acquire the agent identity from a real registry so that
      // active() returns the same name that appears in the comment
      // body signature. Using testIdentity() would mismatch because
      // its name ("test-runner") is not in the theme pool.
      const identityRegistry = new Registry();
      const agentId = identityRegistry.acquire('transformers', 'openai');

      // Ensure labels exist for the acquired identity
      const { definitions } = await import('loreli/hub');
      await hub.ensure(TEST_REPO, definitions(agentId.labels('action')));

      const sh = hub.as(agentId, 'action');
      const cleanup = new Cleanup(hub, TEST_REPO);

      const issue = await sh.open(TEST_REPO, {
        title: `watch-filter-${Date.now()}`,
        body: 'Agent comment filter test'
      });
      cleanup.issues.push(issue.number);

      const since = new Date(Date.now() - 60000).toISOString();

      // Post a comment through the scoped hub — the body will contain the
      // agent's signature table (| Agent | {agentId.name} |). This comment
      // should be excluded by the watch filter because the name is in the
      // identity registry's active() list.
      await sh.comment(TEST_REPO, issue.number, 'Agent work completed');

      // Post a "human" comment using a non-agent identity that is NOT in
      // the identity registry. The body carries a signature with a name
      // not in the registry, so the watch filter should NOT exclude it.
      const { Identity } = await import('loreli/identity');
      const humanId = new Identity({
        name: 'human-reviewer', instance: 0,
        faction: 'autobots', provider: 'openai',
        model: 'human', theme: 'transformers'
      });
      const humanSh = hub.as(humanId, 'reviewer');
      await humanSh.comment(TEST_REPO, issue.number, 'Looks good, just fix the typo on line 3');

      const orch = { agents: new Map(), cfg: null };
      const ctx = { hub, identityRegistry, orchestrator: orch, action: null };
      const result = await tools.watch.exec(
        { repo: TEST_REPO, pr: issue.number, since },
        ctx
      );
      const parsed = JSON.parse(result.content[0].text);

      // The agent-signed comment should be filtered out, leaving only the
      // human comment. Both comments share the same GitHub author (same token),
      // so the filter must use body signatures, not c.author.
      assert.equal(parsed.status, 'feedback', 'should find human feedback');
      assert.equal(parsed.comments.length, 1,
        'should filter out the agent-signed comment and return only the human comment');
      assert.ok(parsed.comments[0].body.includes('typo'),
        'the human comment should be the one about the typo');

      await cleanup.flush();
    });
  });

  // ── add_agent tool ─────────────────────────────────────

  describe('#add_agent', function addAgentTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-aa-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('spawns agent using discovered backend', async function spawnsReal(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const sid = `add-agent-${Date.now()}`;
      await storage.init(sid);

      const ctx = {
        identityRegistry: registry,
        backendRegistry: backends,
        orchestrator: orch,
        repo: TEST_REPO,
        config: null,
        sessionId: sid,
        storage,
        planner: new PlannerWorkflow(orch, null),
        action: new ActionWorkflow(orch, null),
        review: new ReviewWorkflow(orch, null)
      };

      const result = await tools.add_agent.exec(
        { provider: 'anthropic', role: 'planner' }, ctx
      );
      const text = result.content[0].text;
      assert.ok(text.includes('Agent spawned'));
      assert.ok(text.includes('planner'));

      // Clean up all agents
      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
    });

    it('saves session data before spawn so agent MCP server can hydrate', async function savesBeforeSpawn(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const sid = `add-pre-save-${Date.now()}`;
      await storage.init(sid);

      // Intercept spawn to check storage state at spawn time
      const originalSpawn = orch.spawn.bind(orch);
      let dataAtSpawnTime = null;
      orch.spawn = async function interceptedSpawn(agent) {
        // Check if session data exists BEFORE spawn completes
        dataAtSpawnTime = await storage.load(sid, agent.identity.name);
        return originalSpawn(agent);
      };

      const ctx = {
        identityRegistry: registry,
        backendRegistry: backends,
        orchestrator: orch,
        repo: TEST_REPO,
        config: null,
        sessionId: sid,
        storage,
        planner: new PlannerWorkflow(orch, null),
        action: new ActionWorkflow(orch, null),
        review: new ReviewWorkflow(orch, null)
      };

      await tools.add_agent.exec({ provider: 'anthropic', role: 'planner' }, ctx);

      assert.ok(dataAtSpawnTime, 'session data should exist before spawn() is called');
      assert.equal(dataAtSpawnTime.role, 'planner', 'saved role should match');
      assert.equal(dataAtSpawnTime.repo, TEST_REPO, 'saved repo should match');
      assert.ok(dataAtSpawnTime.identity, 'saved identity should exist');

      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
    });

    it('picks a random provider when provider is omitted', async function randomProvider(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const sid = `add-rand-${Date.now()}`;
      await storage.init(sid);

      const ctx = {
        identityRegistry: registry,
        backendRegistry: backends,
        orchestrator: orch,
        repo: TEST_REPO,
        config: null,
        sessionId: sid,
        storage,
        planner: new PlannerWorkflow(orch, null),
        action: new ActionWorkflow(orch, null),
        review: new ReviewWorkflow(orch, null)
      };

      // Omit provider — system should pick one from available backends
      const result = await tools.add_agent.exec(
        { role: 'planner' }, ctx
      );

      assert.ok(!result.isError, `add_agent without provider failed: ${result.content?.[0]?.text}`);
      const text = result.content[0].text;
      assert.ok(text.includes('Agent spawned'), 'should spawn successfully');
      assert.ok(text.includes('Provider:'), 'should report which provider was selected');

      // The selected provider must be one of the available ones
      const available = backends.providers();
      const match = text.match(/Provider: ([\w-]+)/);
      assert.ok(match, 'should contain Provider line');
      assert.ok(available.includes(match[1]),
        `selected provider "${match[1]}" should be in available: ${available.join(', ')}`);

      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
    });

    it('errors when provider omitted and no backends available', async function noBackendsRandom() {
      const emptyBackends = new BackendRegistry();
      // Don't call discover() — no backends available

      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: emptyBackends, storage
      });

      const ctx = {
        identityRegistry: registry,
        backendRegistry: emptyBackends,
        orchestrator: orch,
        repo: 'owner/repo',
        config: null,
        sessionId: null,
        storage,
        planner: new PlannerWorkflow(orch, null),
        action: new ActionWorkflow(orch, null),
        review: new ReviewWorkflow(orch, null)
      };

      await assert.rejects(
        () => tools.add_agent.exec({ role: 'planner' }, ctx),
        { message: /No providers available/ }
      );
    });

    it('ensures model-specific labels when adding (real GitHub)', async function ensuresLabels(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const config = new Config();
      config.merge({ model: 'balanced', theme: 'transformers', labels: { track: true } });

      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const sid = `add-agent-labels-${Date.now()}`;
      await storage.init(sid);

      const ctx = {
        hub, config, storage, repo: TEST_REPO,
        identityRegistry: registry,
        backendRegistry: backends,
        orchestrator: orch,
        sessionId: sid,
        planner: new PlannerWorkflow(orch, hub),
        action: new ActionWorkflow(orch, hub),
        review: new ReviewWorkflow(orch, hub)
      };

      const result = await tools.add_agent.exec(
        { provider: 'anthropic', role: 'action' }, ctx
      );
      assert.ok(!result.isError, `add_agent should succeed: ${result.content?.[0]?.text}`);

      const labels = await hub.labels(TEST_REPO);
      const names = labels.map(function n(l) { return l.name; });
      assert.ok(names.includes('loreli'), 'Should have loreli label');
      assert.ok(names.some(function provider(l) { return l.startsWith('loreli:'); }));

      // Clean up all agents
      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
    });

    it('second agent inherits theme from the first agent (theme coherence)', async function themeCoherence(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const localReg = new Registry();
      const orch = new Orchestrator({
        hub: null, identityRegistry: localReg,
        backendRegistry: backends, storage
      });

      const sid = `theme-coherence-${Date.now()}`;
      await storage.init(sid);

      const config = new Config();
      config.file = { theme: ['pokemon', 'marvel', 'zelda'] };

      const ctx = {
        identityRegistry: localReg,
        backendRegistry: backends,
        orchestrator: orch,
        repo: TEST_REPO,
        config,
        sessionId: sid,
        storage,
        planner: new PlannerWorkflow(orch, null),
        action: new ActionWorkflow(orch, null),
        review: new ReviewWorkflow(orch, null)
      };

      // Add first agent — picks a random theme from the list
      const r1 = await tools.add_agent.exec({ role: 'action' }, ctx);
      assert.ok(!r1.isError, `first agent failed: ${r1.content?.[0]?.text}`);

      const first = [...orch.agents.values()][0];
      const pickedTheme = first.identity.theme;

      // Add second agent — should inherit the first agent's theme
      const r2 = await tools.add_agent.exec({ role: 'reviewer' }, ctx);
      assert.ok(!r2.isError, `second agent failed: ${r2.content?.[0]?.text}`);

      const second = [...orch.agents.values()][1];
      assert.equal(second.identity.theme, pickedTheme,
        'reviewer should inherit the same theme as the action agent');

      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
      }
    });
  });

  // ── Agent tools (plan, pr, comment) ─────────────────────

  describe('#plan (agent tool)', function planTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-plan-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('errors when agent context is missing', async function contextGuard() {
      const ctx = { hub: createHub(), storage, sessionId: null, agentName: null };
      const result = await tools.plan.exec({ action: 'create', title: 'T', body: 'B' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Agent context not available'));
    });

    it('errors on unknown action', async function unknownAction() {
      const sid = `plan-unknown-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner', repo: 'owner/repo', task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'invalid' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Unknown action'));
    });

    it('errors when hub not initialized', async function noHub() {
      const result = await tools.plan.exec({ action: 'create' }, { hub: null, sessionId: 'x', agentName: 'y', storage });
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Hub not initialized'));
    });

    it('create requires title and body', async function createValidation() {
      const sid = `plan-create-val-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'create', title: 'T' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('requires title and body'));
    });

    it('verdict rejects invalid decision', async function invalidDecision() {
      const sid = `plan-verdict-val-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO,
        task: { type: 'review_discussion', discussionId: 'D_abc' }
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'verdict', decision: 'maybe', comment: 'hmm' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Invalid decision'));
    });

    it('create rejects non-planner role', async function createRoleGuard() {
      const sid = `plan-role-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'create', title: 'T', body: 'B' }, ctx);
      assert.ok(result.isError, 'action agent should not be able to create plans');
      assert.ok(result.content[0].text.includes('planner'), 'error should mention planner role');
    });

    it('revise rejects non-planner role', async function reviseRoleGuard() {
      const sid = `plan-revise-role-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO,
        task: { type: 'revise_discussion', discussionId: 'D_abc' }
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'revise', body: 'Updated', comment: 'Fixed' }, ctx);
      assert.ok(result.isError, 'reviewer should not be able to revise plans');
      assert.ok(result.content[0].text.includes('planner'), 'error should mention planner role');
    });

    it('verdict rejects non-reviewer role', async function verdictRoleGuard() {
      const sid = `plan-verdict-role-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner', repo: TEST_REPO,
        task: { type: 'review_discussion', discussionId: 'D_abc' }
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'verdict', decision: 'approved', comment: 'good' }, ctx);
      assert.ok(result.isError, 'planner should not be able to verdict their own plans');
      assert.ok(result.content[0].text.includes('reviewer'), 'error should mention reviewer role');
    });

    it('revise errors when task context missing', async function reviseMissingTask() {
      const sid = `plan-revise-miss-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'revise', body: 'Updated', comment: 'Fixed' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('discussionId'));
    });

    it('verdict rejects reviewer who did not claim the discussion', async function verdictNonClaimer() {
      const { mark } = await import('loreli/marker');

      const hub = {
        discussion: async () => ({
          id: 'D_42', number: 42, title: 'Test Plan',
          body: 'Plan content',
          comments: [
            { id: 'c1', body: `${mark('review-claim', { agent: 'megatron-0' })}\nClaimed.`, author: 'test' }
          ]
        }),
        as: () => ({
          discussionComment: async () => {}
        }),
        applyDiscussionLabels: async () => {}
      };

      const sid = `plan-verdict-claim-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'ironhide-0', {
        identity: { name: 'ironhide-0', character: 'ironhide', instance: 0, provider: 'openai', faction: 'autobots', model: 'test', theme: 'transformers' },
        role: 'reviewer', repo: TEST_REPO,
        task: { type: 'review_discussion', discussion: 42, discussionId: 'D_42' }
      });

      const ctx = { hub, storage, sessionId: sid, agentName: 'ironhide-0' };
      const result = await tools.plan.exec(
        { action: 'verdict', decision: 'approved', comment: 'Looks good' },
        ctx
      );

      assert.ok(result.isError, 'verdict from non-claiming reviewer should be rejected');
      assert.ok(result.content[0].text.includes('claimed'),
        'error message should mention claim ownership');
    });

    it('verdict succeeds for re-review when current reviewer is the latest claimer', async function verdictReReview() {
      const { mark } = await import('loreli/marker');

      let labelApplied = null;
      let commentPosted = null;
      const hub = {
        discussion: async () => ({
          id: 'D_42', number: 42, title: 'Test Plan',
          body: 'Plan content',
          comments: [
            { id: 'c1', body: `${mark('review-claim', { agent: 'ironhide-0' })}\nClaimed.`, author: 'test' },
            { id: 'c2', body: `${mark('review-claim', { agent: 'ratchet-0' })}\nClaimed.`, author: 'test' }
          ]
        }),
        as: () => ({
          discussionComment: async (id, body) => { commentPosted = { id, body }; }
        }),
        applyDiscussionLabels: async (repo, id, labels) => { labelApplied = { repo, id, labels }; }
      };

      const sid = `plan-verdict-rereview-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'ratchet-0', {
        identity: { name: 'ratchet-0', character: 'ratchet', instance: 0, provider: 'openai', faction: 'autobots', model: 'test', theme: 'transformers' },
        role: 'reviewer', repo: TEST_REPO,
        task: { type: 'review_discussion', discussion: 42, discussionId: 'D_42' }
      });

      const ctx = { hub, storage, sessionId: sid, agentName: 'ratchet-0' };
      const result = await tools.plan.exec(
        { action: 'verdict', decision: 'approved', comment: 'Looks good after revision' },
        ctx
      );

      assert.ok(!result.isError, `verdict should succeed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('Verdict: approved'));
      assert.ok(commentPosted, 'comment should have been posted');
      assert.deepEqual(labelApplied?.labels, ['loreli:approved']);
    });

    it('create creates a discussion (real GitHub)', async function createDiscussion(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await ensureTestLabels(hub, TEST_REPO);
      const identity = testIdentity();
      const cleanup = new Cleanup(hub, TEST_REPO);

      const sid = `plan-create-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'planner', repo: TEST_REPO, task: null
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.plan.exec({
        action: 'create',
        title: `plan-tool-test-${Date.now()}`,
        body: 'Integration test plan'
      }, ctx);

      assert.ok(!result.isError, `plan/create failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('Created plan discussion'));

      // Extract discussion number for cleanup
      const numMatch = result.content[0].text.match(/#(\d+)/);
      if (numMatch) cleanup.discussions.push(parseInt(numMatch[1], 10));

      await cleanup.flush();
    });
  });

  describe('#pr (agent tool)', function prTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-pr-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('errors when agent context is missing', async function contextGuard() {
      const ctx = { hub: createHub(), storage, sessionId: null, agentName: null };
      const result = await tools.pr.exec({ action: 'create', title: 'T', body: 'B', head: 'main' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Agent context not available'));
    });

    it('errors on unknown action', async function unknownAction() {
      const sid = `pr-unknown-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: 'owner/repo', task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.pr.exec({ action: 'yolo' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Unknown action'));
    });

    it('create rejects non-action role', async function createRoleGuard() {
      const sid = `pr-create-role-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.pr.exec({ action: 'create', title: 'T', body: 'B', head: 'main' }, ctx);
      assert.ok(result.isError, 'reviewer should not be able to create PRs');
      assert.ok(result.content[0].text.includes('action'), 'error should mention action role');
    });

    it('review rejects non-reviewer role', async function reviewRoleGuard() {
      const sid = `pr-review-role-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO,
        task: { type: 'review_pr', pr: 42 }
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.pr.exec({ action: 'review', event: 'APPROVE', body: 'LGTM' }, ctx);
      assert.ok(result.isError, 'action agent should not be able to review PRs');
      assert.ok(result.content[0].text.includes('reviewer'), 'error should mention reviewer role');
    });

    it('review rejects invalid event', async function invalidEvent() {
      const sid = `pr-review-val-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO,
        task: { type: 'review_pr', pr: 1 }
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.pr.exec({ action: 'review', event: 'YOLO', body: 'test' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Invalid event'));
    });

    it('review errors when task context missing', async function reviewMissingTask() {
      const sid = `pr-review-miss-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.pr.exec({ action: 'review', event: 'APPROVE', body: 'LGTM' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Task context missing'));
    });

    it('create blocks when configured pre-PR validation command fails', async function createValidationBlock() {
      const sid = `pr-val-block-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: { type: 'work_issue', issue: 7 }
      });

      const config = new Config();
      config.merge({
        pr: {
          validation: { command: 'exit 7' },
          selfReview: { enabled: false }
        }
      });

      const wsRoot = join(tmpDir, 'workspaces');
      await mkdir(pathFor('opt-0', wsRoot), { recursive: true });

      let proposed = false;
      const hub = {
        as: function as() {
          return {
            async propose() {
              proposed = true;
              return { number: 1, url: 'https://example.test/pr/1' };
            }
          };
        }
      };

      const ctx = {
        hub, storage, sessionId: sid, agentName: 'opt-0',
        config, home: tmpDir
      };
      const result = await tools.pr.exec({
        action: 'create',
        title: 'Test',
        body: 'Body',
        head: 'opt-0/issue-7'
      }, ctx);

      assert.ok(result.isError, 'validation failure must block PR creation');
      assert.ok(result.content[0].text.includes('pre-PR validation failed'),
        'error should mention validation gate failure');
      assert.equal(proposed, false, 'PR propose must not run when validation fails');
    });

    it('create requires self-review preview before confirm=true', async function createRequiresSelfReviewPreview() {
      const sid = `pr-self-review-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: { type: 'work_issue', issue: 8 }
      });

      const config = new Config();
      config.merge({
        pr: {
          validation: { command: 'true' },
          selfReview: { enabled: true }
        }
      });

      const wsRoot = join(tmpDir, 'workspaces');
      await mkdir(pathFor('opt-0', wsRoot), { recursive: true });

      let proposeCalls = 0;
      const hub = {
        as: function as() {
          return {
            async propose() {
              proposeCalls++;
              return { number: 8, url: 'https://example.test/pr/8' };
            }
          };
        }
      };

      const ctx = {
        hub, storage, sessionId: sid, agentName: 'opt-0',
        config, home: tmpDir
      };

      const first = await tools.pr.exec({
        action: 'create',
        title: 'Self review',
        body: 'Body',
        head: 'opt-0/issue-8'
      }, ctx);
      assert.ok(!first.isError, 'first self-review call should return preview info');
      assert.ok(first.content[0].text.includes('Self-review preview'),
        'first call should return diff/stat preview');
      assert.equal(proposeCalls, 0, 'first call must not create PR');

      const second = await tools.pr.exec({
        action: 'create',
        title: 'Self review',
        body: 'Body',
        head: 'opt-0/issue-8',
        confirm: true
      }, ctx);
      assert.ok(!second.isError, `confirmed self-review create failed: ${second.content?.[0]?.text}`);
      assert.ok(second.content[0].text.includes('Created PR #8'),
        'confirmed second call should create PR');
      assert.equal(proposeCalls, 1, 'PR create should run once on confirmed call');
    });

    it('create rejects confirm=true when preview was not generated', async function createConfirmWithoutPreview() {
      const sid = `pr-self-review-stale-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: { type: 'work_issue', issue: 9 }
      });

      const config = new Config();
      config.merge({
        pr: {
          validation: { command: 'true' },
          selfReview: { enabled: true }
        }
      });

      const wsRoot = join(tmpDir, 'workspaces');
      await mkdir(pathFor('opt-0', wsRoot), { recursive: true });

      let proposed = false;
      const hub = {
        as: function as() {
          return {
            async propose() {
              proposed = true;
              return { number: 9, url: 'https://example.test/pr/9' };
            }
          };
        }
      };

      const ctx = {
        hub, storage, sessionId: sid, agentName: 'opt-0',
        config, home: tmpDir
      };

      const result = await tools.pr.exec({
        action: 'create',
        title: 'Direct confirm',
        body: 'Body',
        head: 'opt-0/issue-9',
        confirm: true
      }, ctx);
      assert.ok(result.isError, 'confirm=true without preview must fail');
      assert.ok(result.content[0].text.includes('Self-review confirmation missing or stale'),
        'error should direct agent to run preview first');
      assert.equal(proposed, false, 'PR propose must not run when preview is missing');
    });

    it('create still enforces validation after self-review confirmation', async function createSelfReviewValidationParity() {
      const sid = `pr-self-review-validate-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: { type: 'work_issue', issue: 10 }
      });

      const config = new Config();
      config.merge({
        pr: {
          selfReview: { enabled: true },
          validation: { command: 'exit 5' }
        }
      });

      const wsRoot = join(tmpDir, 'workspaces');
      await mkdir(pathFor('opt-0', wsRoot), { recursive: true });

      let proposed = false;
      const hub = {
        as: function as() {
          return {
            async propose() {
              proposed = true;
              return { number: 10, url: 'https://example.test/pr/10' };
            }
          };
        }
      };

      const ctx = {
        hub, storage, sessionId: sid, agentName: 'opt-0',
        config, home: tmpDir
      };

      const previewResult = await tools.pr.exec({
        action: 'create',
        title: 'Self review + validation',
        body: 'Body',
        head: 'opt-0/issue-10'
      }, ctx);
      assert.ok(!previewResult.isError, 'first call should provide self-review preview');

      const confirmResult = await tools.pr.exec({
        action: 'create',
        title: 'Self review + validation',
        body: 'Body',
        head: 'opt-0/issue-10',
        confirm: true
      }, ctx);
      assert.ok(confirmResult.isError,
        'validation failure must still block confirmed self-review flow');
      assert.ok(confirmResult.content[0].text.includes('pre-PR validation failed'),
        'confirmed flow should report validation failure');
      assert.equal(proposed, false,
        'PR propose must not run when validation fails after self-review confirm');
    });

    it('creates configured PR base branch from repo default branch when missing', async function createProvisionConfiguredBase() {
      const sid = `pr-base-provision-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action',
        repo: TEST_REPO,
        task: { type: 'work_issue', issue: 11 }
      });

      const config = new Config();
      config.merge({
        merge: { base: 'loreli' },
        pr: {
          validation: { command: '' },
          selfReview: { enabled: false }
        }
      });

      const wsRoot = join(tmpDir, 'workspaces');
      await mkdir(pathFor('opt-0', wsRoot), { recursive: true });

      const calls = [];
      const forks = [];
      let hasLoreliBranch = false;

      function invalidBaseError() {
        const err = new Error('Validation Failed');
        err.status = 422;
        err.response = {
          data: {
            errors: [
              { resource: 'PullRequest', field: 'base', code: 'invalid' }
            ]
          }
        };
        return err;
      }

      const hub = {
        repo: async function repo() { return { default_branch: 'main' }; },
        branch: async function branch(_repo, name) {
          if (name === 'main') return { name: 'main', sha: 'main-sha' };
          if (name === 'loreli' && hasLoreliBranch) return { name: 'loreli', sha: 'loreli-sha' };
          const err = new Error('Not Found');
          err.status = 404;
          throw err;
        },
        fork: async function fork(_repo, opts) {
          forks.push(opts);
          hasLoreliBranch = true;
          return { name: opts.name, sha: 'loreli-sha' };
        },
        pulls: async function pulls() { return []; },
        update: async function update() {},
        as: function as() {
          return {
            async propose(_repo, opts) {
              calls.push({ head: opts.head, base: opts.base });
              if (opts.base === 'loreli' && !hasLoreliBranch) throw invalidBaseError();
              if (opts.base !== 'loreli') throw new Error(`unexpected base fallback: ${opts.base}`);
              return { number: 11, url: 'https://example.test/pr/11' };
            }
          };
        }
      };

      const ctx = {
        hub, storage, sessionId: sid, agentName: 'opt-0',
        config, home: tmpDir
      };

      const result = await tools.pr.exec({
        action: 'create',
        title: 'Provision configured base',
        body: 'Body',
        head: 'opt-0/issue-11'
      }, ctx);

      assert.ok(!result.isError, `create with configured base provisioning failed: ${result.content?.[0]?.text}`);
      assert.deepEqual(forks, [{ name: 'loreli', from: 'main' }],
        'create should provision configured base branch from default branch once');
      assert.deepEqual(calls, [{ head: 'opt-0/issue-11', base: 'loreli' }],
        'create should target configured base branch without falling back to default base');
      assert.ok(result.content[0].text.includes('Created PR #11'));
    });

    it('create falls back to update when PR already exists (real GitHub)', async function createFallback(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;

      const hub = createHub();
      const identity = testIdentity();
      await ensureTestLabels(hub, TEST_REPO);

      const cleanup = new Cleanup(hub, TEST_REPO);
      const scoped = hub.as(identity, 'action');

      const branchName = `pr-fallback-${Date.now()}`;
      const repoInfo = await hub.repo(TEST_REPO);
      await hub.fork(TEST_REPO, { name: branchName });
      await scoped.write(TEST_REPO, `test-artifacts/pr-fallback-${Date.now()}.md`, {
        content: 'fallback test',
        message: 'test: pr fallback file',
        branch: branchName
      });

      const pr = await scoped.propose(TEST_REPO, {
        title: 'Original title',
        body: 'Original body',
        head: branchName,
        base: repoInfo.default_branch
      });
      cleanup.prs.push(pr.number);
      cleanup.branches.push(branchName);

      try {
        const sid = `pr-fallback-${Date.now()}`;
        await storage.init(sid);
        await storage.save(sid, identity.name, {
          identity: { name: identity.name, provider: identity.provider },
          role: 'action', repo: TEST_REPO,
          task: { type: 'work', issue: 99 }
        });

        const config = new Config();
        config.merge({
          pr: {
            validation: { command: '' },
            selfReview: { enabled: false }
          }
        });

        const ctx = {
          hub, storage, sessionId: sid, agentName: identity.name,
          config
        };
        const result = await tools.pr.exec({
          action: 'create',
          title: 'Updated title',
          body: 'Updated body',
          head: branchName
        }, ctx);

        assert.ok(!result.isError, `create fallback failed: ${result.content?.[0]?.text}`);
        assert.ok(result.content[0].text.includes(`PR #${pr.number}`), 'should reference existing PR number');
        assert.ok(result.content[0].text.includes('Updated'), 'should indicate update');

        const updated = await hub.pull(TEST_REPO, pr.number);
        assert.equal(updated.title, 'Updated title', 'PR title should be updated');
        assert.ok(updated.body.includes('Updated body'), 'PR body should be updated');
      } finally {
        await cleanup.flush();
      }
    });

    it('review applies loreli:approved label on APPROVE (real GitHub)', async function reviewApplyLabel(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;

      const hub = createHub();
      const identity = testIdentity();
      await ensureTestLabels(hub, TEST_REPO);

      // Ensure verdict labels exist in the repo
      const { definitions } = await import('loreli/hub');
      await hub.ensure(TEST_REPO, definitions(['loreli:approved', 'loreli:changes-requested']));

      const cleanup = new Cleanup(hub, TEST_REPO);
      const scoped = hub.as(identity, 'action');

      // Create a branch + file + PR for review
      const branchName = `review-label-${Date.now()}`;
      const repoInfo = await hub.repo(TEST_REPO);
      await hub.fork(TEST_REPO, { name: branchName });
      await scoped.write(TEST_REPO, `test-artifacts/review-label-${Date.now()}.md`, {
        content: 'review label test',
        message: 'test: review label file',
        branch: branchName
      });
      const pr = await scoped.propose(TEST_REPO, {
        title: `Review label test ${Date.now()}`,
        body: 'Integration test PR for review label application',
        head: branchName,
        base: repoInfo.default_branch
      });
      cleanup.prs.push(pr.number);
      cleanup.branches.push(branchName);

      try {
        // Submit APPROVE review via the tool
        const sid = `pr-review-label-${Date.now()}`;
        await storage.init(sid);
        await storage.save(sid, identity.name, {
          identity: { name: identity.name, provider: identity.provider },
          role: 'reviewer', repo: TEST_REPO,
          task: { type: 'review_pr', pr: pr.number }
        });

        const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
        const result = await tools.pr.exec({ action: 'review', event: 'APPROVE', body: 'LGTM — label test' }, ctx);
        assert.ok(!result.isError, `review failed: ${result.content?.[0]?.text}`);
        assert.ok(result.content[0].text.includes('Label applied'));

        // Verify label was applied
        const [owner, name] = TEST_REPO.split('/');
        const { data: prData } = await hub.client.issues.get({ owner, repo: name, issue_number: pr.number });
        const labelNames = prData.labels.map(function name(l) { return l.name; });
        assert.ok(labelNames.includes('loreli:approved'), `PR should have loreli:approved label, found: ${labelNames.join(', ')}`);
      } finally {
        await cleanup.flush();
      }
    });

    it('review applies loreli:changes-requested label and removes loreli:approved (real GitHub)', async function reviewRequestChangesLabel(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;

      const hub = createHub();
      const identity = testIdentity();
      await ensureTestLabels(hub, TEST_REPO);

      const { definitions } = await import('loreli/hub');
      await hub.ensure(TEST_REPO, definitions(['loreli:approved', 'loreli:changes-requested']));

      const cleanup = new Cleanup(hub, TEST_REPO);
      const scoped = hub.as(identity, 'action');

      const branchName = `review-cr-label-${Date.now()}`;
      const repoInfo = await hub.repo(TEST_REPO);
      await hub.fork(TEST_REPO, { name: branchName });
      await scoped.write(TEST_REPO, `test-artifacts/review-cr-label-${Date.now()}.md`, {
        content: 'review changes-requested label test',
        message: 'test: review cr label file',
        branch: branchName
      });
      const pr = await scoped.propose(TEST_REPO, {
        title: `Review CR label test ${Date.now()}`,
        body: 'Integration test PR for changes-requested label',
        head: branchName,
        base: repoInfo.default_branch
      });
      cleanup.prs.push(pr.number);
      cleanup.branches.push(branchName);

      try {
        // Pre-seed loreli:approved on the PR to verify removal
        await hub.label(TEST_REPO, pr.number, ['loreli:approved']);

        const sid = `pr-review-cr-${Date.now()}`;
        await storage.init(sid);
        await storage.save(sid, identity.name, {
          identity: { name: identity.name, provider: identity.provider },
          role: 'reviewer', repo: TEST_REPO,
          task: { type: 'review_pr', pr: pr.number }
        });

        const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
        const result = await tools.pr.exec({ action: 'review', event: 'REQUEST_CHANGES', body: 'Needs work' }, ctx);
        assert.ok(!result.isError, `review failed: ${result.content?.[0]?.text}`);

        // Verify loreli:changes-requested is present and loreli:approved is removed
        const [owner, name] = TEST_REPO.split('/');
        const { data: prData } = await hub.client.issues.get({ owner, repo: name, issue_number: pr.number });
        const labelNames = prData.labels.map(function name(l) { return l.name; });
        assert.ok(labelNames.includes('loreli:changes-requested'),
          `PR should have loreli:changes-requested, found: ${labelNames.join(', ')}`);
        assert.ok(!labelNames.includes('loreli:approved'),
          `PR should NOT have loreli:approved after REQUEST_CHANGES, found: ${labelNames.join(', ')}`);
      } finally {
        await cleanup.flush();
      }
    });
  });

  describe('#comment (agent tool)', function commentTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-cmt-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('errors when agent context is missing', async function contextGuard() {
      const ctx = { hub: createHub(), storage, sessionId: null, agentName: null };
      const result = await tools.comment.exec({ body: 'Test' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Agent context not available'));
    });

    it('errors when no work item assigned', async function noWorkItem() {
      const sid = `cmt-nowork-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: null, claimedIssue: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.comment.exec({ body: 'Test' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('No work item'));
    });

    it('body is required', async function bodyRequired() {
      const ctx = { hub: createHub(), storage };
      const result = await tools.comment.exec({}, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('body is required'));
    });

    it('posts stamped comment on claimed issue (real GitHub)', async function commentOnIssue(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await ensureTestLabels(hub, TEST_REPO);
      const identity = testIdentity();
      const cleanup = new Cleanup(hub, TEST_REPO);

      const sh = hub.as(identity, 'action');
      const issue = await sh.open(TEST_REPO, {
        title: `comment-tool-test-${Date.now()}`,
        body: 'Comment tool integration test'
      });
      cleanup.issues.push(issue.number);

      const sid = `cmt-issue-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'action', repo: TEST_REPO,
        task: { type: 'work_issue', issue: issue.number },
        claimedIssue: issue.number
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.comment.exec({ body: 'Ready for review' }, ctx);

      assert.ok(!result.isError, `comment failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes(`#${issue.number}`));

      // Verify the comment was stamped
      const comments = await hub.comments(TEST_REPO, issue.number);
      const last = comments.at(-1);
      assert.ok(last.body.includes('Ready for review'));
      assert.ok(last.body.includes('| Agent |'), 'Comment should have agent stamp');

      await cleanup.flush();
    });

    it('prefers PR over issue for regular comments (real GitHub)', async function commentPrefersPr(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await ensureTestLabels(hub, TEST_REPO);
      const identity = testIdentity();
      const cleanup = new Cleanup(hub, TEST_REPO);

      const sh = hub.as(identity, 'action');

      // Create two issues — one as the "claimed issue", one standing in
      // for the PR. GitHub's comment API is identical for issues and PRs,
      // so this validates routing without needing a real branch/PR.
      const issue = await sh.open(TEST_REPO, {
        title: `comment-pr-target-issue-${Date.now()}`,
        body: 'Represents the claimed issue'
      });
      cleanup.issues.push(issue.number);

      const prStandin = await sh.open(TEST_REPO, {
        title: `comment-pr-target-pr-${Date.now()}`,
        body: 'Represents the PR for routing verification'
      });
      cleanup.issues.push(prStandin.number);

      const sid = `cmt-pr-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'action', repo: TEST_REPO,
        task: { type: 'work_issue', issue: issue.number, pr: prStandin.number },
        claimedIssue: issue.number
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.comment.exec({ body: 'Changes addressed' }, ctx);

      assert.ok(!result.isError, `comment failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes(`#${prStandin.number}`),
        `should target PR #${prStandin.number}, got: ${result.content[0].text}`);

      const prComments = await hub.comments(TEST_REPO, prStandin.number);
      const last = prComments.at(-1);
      assert.ok(last.body.includes('Changes addressed'),
        'PR should contain the comment body');

      await cleanup.flush();
    });

    it('claim targets issue even when PR exists (real GitHub)', async function claimIgnoresPr(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await ensureTestLabels(hub, TEST_REPO);
      const identity = testIdentity();
      const cleanup = new Cleanup(hub, TEST_REPO);

      const sh = hub.as(identity, 'action');

      const issue = await sh.open(TEST_REPO, {
        title: `claim-with-pr-issue-${Date.now()}`,
        body: 'Represents the claimed issue'
      });
      cleanup.issues.push(issue.number);

      const prStandin = await sh.open(TEST_REPO, {
        title: `claim-with-pr-pr-${Date.now()}`,
        body: 'Represents the PR — claim should NOT target this'
      });
      cleanup.issues.push(prStandin.number);

      const sid = `cmt-claim-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'action', repo: TEST_REPO,
        task: { type: 'work_issue', issue: issue.number, pr: prStandin.number },
        claimedIssue: issue.number
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.comment.exec({ claim: true }, ctx);

      assert.ok(!result.isError, `claim failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes(`#${issue.number}`),
        `claim should target issue #${issue.number}, got: ${result.content[0].text}`);

      const issueComments = await hub.comments(TEST_REPO, issue.number);
      const last = issueComments.at(-1);
      assert.ok(hasMarker(last.body, 'claim'), 'Claim comment should contain loreli:claim marker');
      assert.ok(last.body.includes(identity.name),
        'Claim visible text should include agent name');

      // Verify the PR stand-in received no claim comment
      const prComments = await hub.comments(TEST_REPO, prStandin.number);
      assert.equal(prComments.length, 0,
        'PR should not receive any claim comments');

      await cleanup.flush();
    });
  });

  // ── Abandon tool ─────────────────────────────────────

  describe('#comment (abandon)', function abandonTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-abn-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('errors when reason is missing', async function reasonRequired() {
      const ctx = { hub: createHub(), storage, sessionId: null, agentName: null };
      const result = await tools.comment.exec({ abandon: true }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('abandon requires reason'));
    });

    it('errors when no issue is assigned', async function noIssue() {
      const sid = `abn-noissue-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: null, claimedIssue: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.comment.exec({ abandon: true, reason: 'impossible' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('No issue to abandon'));
    });

    it('posts abandon comment, labels, and closes issue (real GitHub)', async function abandonIssue(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      await ensureTestLabels(hub, TEST_REPO);
      const identity = testIdentity();
      const cleanup = new Cleanup(hub, TEST_REPO);

      const sh = hub.as(identity, 'action');
      const issue = await sh.open(TEST_REPO, {
        title: `abandon-test-${Date.now()}`,
        body: 'Abandon tool integration test'
      });
      cleanup.issues.push(issue.number);

      const sid = `abn-real-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'action', repo: TEST_REPO,
        task: { type: 'work_issue', issue: issue.number },
        claimedIssue: issue.number
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.comment.exec({
        abandon: true,
        reason: 'Directory does not exist in the repository'
      }, ctx);

      assert.ok(!result.isError, `abandon failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('Abandoned'));
      assert.ok(result.content[0].text.includes('loreli:abandoned'));

      // Verify issue is closed
      const updated = await hub.issue(TEST_REPO, issue.number);
      assert.equal(updated.state, 'closed');

      // Verify labels
      assert.ok(updated.labels.includes('loreli:abandoned'));
      assert.ok(updated.labels.includes('loreli:needs-attention'));

      // Verify abandon marker in comments
      const comments = await hub.comments(TEST_REPO, issue.number);
      const abandon = comments.find(function hasAbandon(c) { return hasMarker(c.body, 'abandon'); });
      assert.ok(abandon, 'Should have abandon marker comment');

      await cleanup.flush();
    });
  });

  // ── Plan resolve ────────────────────────────────────

  describe('#plan (resolve)', function planResolveTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-resolve-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('errors when body is missing', async function bodyRequired() {
      const sid = `res-nobody-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'planner', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'resolve' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('resolve requires body'));
    });

    it('errors when called by non-planner', async function rolGuard() {
      const sid = `res-role-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: TEST_REPO, task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.plan.exec({ action: 'resolve', body: 'no work needed' }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('restricted to planner'));
    });

    it('creates and closes a discussion (real GitHub)', async function resolveDiscussion(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      const identity = testIdentity();

      const sid = `res-real-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'planner', repo: TEST_REPO, task: null
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.plan.exec({
        action: 'resolve',
        body: 'The requested feature already exists in the codebase.'
      }, ctx);

      assert.ok(!result.isError, `resolve failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('Resolved'));
      assert.ok(result.content[0].text.includes('No work needed'));
    });
  });

  // ── Plan rejected verdict ───────────────────────────

  describe('#plan (verdict=rejected)', function planRejectedTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-rej-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('accepts rejected as a valid decision', async function rejectedValid(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;
      const hub = createHub();
      const identity = testIdentity();

      // Create a discussion to reject
      const cat = await hub.category(TEST_REPO, 'Loreli');
      const scoped = hub.as(identity, 'reviewer');
      const disc = await scoped.discuss(TEST_REPO, {
        title: `reject-test-${Date.now()}`,
        body: 'Discussion to reject',
        categoryId: cat.id,
        repositoryId: cat.repositoryId
      });

      const sid = `rej-real-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, identity.name, {
        identity: identity.toJSON(),
        role: 'reviewer', repo: TEST_REPO,
        task: { type: 'review_discussion', discussion: disc.number, discussionId: disc.id }
      });

      const ctx = { hub, storage, sessionId: sid, agentName: identity.name };
      const result = await tools.plan.exec({
        action: 'verdict',
        decision: 'rejected',
        comment: 'This plan is fundamentally unfeasible.'
      }, ctx);

      assert.ok(!result.isError, `verdict failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('rejected'));

      // Verify discussion is closed
      const updated = await hub.discussion(TEST_REPO, disc.number);
      assert.ok(updated.closed, 'Discussion should be closed after rejection');

      // Cleanup
      await hub.deleteDiscussion(disc.id);
    });
  });

  // ── Read tool ────────────────────────────────────────

  describe('#read (agent tool)', function readTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-read-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('errors when agent context is missing', async function contextGuard() {
      const ctx = { hub: createHub(), storage, sessionId: null, agentName: null };
      const result = await tools.read.exec({ number: 1 }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Agent context not available'));
    });

    it('errors when hub is not initialized', async function noHub() {
      const sid = `read-nohub-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: 'owner/repo', task: null
      });

      const ctx = { hub: null, storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.read.exec({ number: 1 }, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Hub not initialized'));
    });

    it('errors when number is missing', async function missingNumber() {
      const sid = `read-nonum-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'action', repo: 'owner/repo', task: null
      });

      const ctx = { hub: createHub(), storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.read.exec({}, ctx);
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('number is required'));
    });

    it('fetches issue by number (real GitHub)', async function readsIssue(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;

      const hub = createHub();
      const cleanup = new Cleanup(hub, TEST_REPO);

      // Create a test issue with known acceptance criteria
      const sh = hub.as(testIdentity(), 'action');
      const issue = await sh.open(TEST_REPO, {
        title: `read-tool-test-${Date.now()}`,
        body: 'Acceptance criteria:\n- Must remove the folder\n- Must update README'
      });
      cleanup.issues.push(issue.number);

      const sid = `read-issue-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO, task: null
      });

      const ctx = { hub, storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.read.exec({ number: issue.number }, ctx);

      assert.ok(!result.isError, `read failed: ${result.content?.[0]?.text}`);
      const text = result.content[0].text;
      assert.ok(text.includes('Acceptance criteria'), 'should contain the issue body');
      assert.ok(text.includes('Must remove the folder'), 'should contain acceptance criteria detail');
      assert.ok(text.includes(issue.title), 'should contain the title');

      await cleanup.flush();
    });

    it('fetches pull request by number (real GitHub)', async function readsPR(t) {
      if (skipWithoutToken(t)) return;
      if (skipWithoutTestRepo(t)) return;

      const hub = createHub();
      const sid = `read-pr-${Date.now()}`;
      await storage.init(sid);
      await storage.save(sid, 'opt-0', {
        identity: { name: 'opt-0', provider: 'openai' },
        role: 'reviewer', repo: TEST_REPO, task: null
      });

      // Use PR #1 which is the gating test PR (always present)
      const ctx = { hub, storage, sessionId: sid, agentName: 'opt-0' };
      const result = await tools.read.exec({ number: 1 }, ctx);
      assert.ok(!result.isError, `read failed: ${result.content?.[0]?.text}`);
      assert.ok(result.content[0].text.includes('#1'), 'should contain the PR number');
    });

    it('any role can use the read tool', async function roleAgnostic() {
      const roles = ['action', 'reviewer', 'planner'];

      for (const role of roles) {
        const sid = `read-role-${role}-${Date.now()}`;
        await storage.init(sid);
        await storage.save(sid, 'opt-0', {
          identity: { name: 'opt-0', provider: 'openai' },
          role, repo: 'owner/repo', task: null
        });

        const hub = {
          issue: async () => ({ number: 1, title: 'Test', body: 'Body', state: 'open', author: 'user', labels: [], comments: [] }),
          comments: async () => []
        };

        const ctx = { hub, storage, sessionId: sid, agentName: 'opt-0' };
        const result = await tools.read.exec({ number: 1 }, ctx);
        assert.ok(!result.isError, `${role} should be able to use read tool`);
      }
    });
  });

  // ── Input validation ──────────────────────────────────

  describe('input validation', function validation() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-val-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('start_planning rejects invalid repo format', async function planBadRepo() {
      await assert.rejects(
        () => tools.start_planning.exec({ repo: 'bad-repo', objective: 'test' }, {}),
        { message: /Invalid repository format/ }
      );
    });

    it('start_work rejects invalid repo format', async function workBadRepo() {
      await assert.rejects(
        () => tools.start_work.exec({ repo: 'no-slash', objective: 'test' }, {}),
        { message: /Invalid repository format/ }
      );
    });

    it('hitl rejects non-positive PR number', async function hitlBadPr() {
      await assert.rejects(
        () => tools.hitl.exec({ repo: 'owner/repo', pr: 0 }, {}),
        { message: /positive number/ }
      );
    });

    it('watch rejects non-positive PR number', async function watchBadPr() {
      await assert.rejects(
        () => tools.watch.exec({ repo: 'owner/repo', pr: -1, since: '2026-01-01' }, {}),
        { message: /positive number/ }
      );
    });

    it('add_agent rejects invalid provider when explicitly given', async function addBadProvider() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, config: null, identityRegistry: registry, backendRegistry: backends, storage };
      await assert.rejects(
        () => tools.add_agent.exec({ provider: 'fake', role: 'action' }, ctx),
        { message: /Invalid provider/ }
      );
    });

    it('add_agent rejects invalid role', async function addBadRole() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, config: null, identityRegistry: registry, backendRegistry: backends, storage };
      await assert.rejects(
        () => tools.add_agent.exec({ provider: 'openai', role: 'hacker' }, ctx),
        { message: /Invalid role/ }
      );
    });

    it('stop/shutdown rejects invalid name', async function shutdownBadName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, storage };
      await assert.rejects(
        () => tools.stop.exec({ action: 'shutdown', name: 'bad name with spaces!' }, ctx),
        { message: /Invalid agent name/ }
      );
    });

    it('stop/kill rejects invalid name', async function killBadName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, storage };
      await assert.rejects(
        () => tools.stop.exec({ action: 'kill', name: '' }, ctx),
        { message: /Agent name is required/ }
      );
    });

    it('agents/check rejects invalid name when provided', async function healthBadName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch };
      await assert.rejects(
        () => tools.agents.exec({ action: 'check', name: '../../../etc/passwd' }, ctx),
        { message: /Invalid agent name/ }
      );
    });

    it('team_status rejects invalid repo when provided', async function statusBadRepo() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, storage };
      await assert.rejects(
        () => tools.team_status.exec({ repo: 'not valid' }, ctx),
        { message: /Invalid repository format/ }
      );
    });

    // escalate validation test removed — tool consolidated into `plan` agent tool

    it('start rejects invalid repo format', async function startBadRepo() {
      await assert.rejects(
        () => tools.start.exec({ repo: 'noslash' }, {}),
        { message: /Invalid repository format/ }
      );
    });

    it('start rejects invalid theme', async function startBadTheme() {
      await assert.rejects(
        () => tools.start.exec({ repo: 'owner/repo', theme: 'naruto' }, {}),
        { message: /Invalid theme/ }
      );
    });

    it('start returns explicit error when repo arg and fallback are both missing', async function startMissingRepo() {
      const result = await tools.start.exec({}, { config: { get() { return undefined; } } });
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes('No repository configured'));
    });
  });

  // ── Environment tool ──────────────────────────────────

  describe('#environment', function environmentTool() {
    it('returns environment report with backends and tmux status', async function envReport() {
      const ctx = { backendRegistry: backends };
      const result = await tools.environment.exec({}, ctx);
      const parsed = JSON.parse(result.content[0].text);
      assert.ok(Array.isArray(parsed.backends));
      assert.ok(Array.isArray(parsed.providers));
      assert.ok(typeof parsed.tmux === 'boolean');
    });

    it('returns graceful error when discover throws', async function envDiscoverFails() {
      const badRegistry = {
        async discover() { throw new Error('disk error'); },
        available() { return []; },
        providers() { return []; }
      };
      const ctx = { backendRegistry: badRegistry };
      const result = await tools.environment.exec({}, ctx);
      assert.equal(result.isError, true,
        'should return isError when discover throws');
      assert.ok(result.content[0].text.includes('disk error'));
    });
  });
});
