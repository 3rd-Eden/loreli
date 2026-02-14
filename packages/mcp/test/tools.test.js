/**
 * Direct tool handler tests — calls tool exec() with real dependencies.
 *
 * Uses real BackendRegistry.discover() to find CLI backends on PATH
 * and creates real agent instances. No stubs, no mocks.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Orchestrator } from 'loreli/orchestrator';
import { PlannerWorkflow } from 'loreli/planner';
import { ActionWorkflow } from 'loreli/action';
import { ReviewWorkflow } from 'loreli/review';
import { Registry } from 'loreli/identity';
import { BackendRegistry } from 'loreli/agent';
import { Storage } from 'loreli/session';
import { Config } from 'loreli/config';
import {
  createHub, createAgent, skipWithoutBackends, resetTestSession, killTestSession,
  Cleanup, TEST_REPO, skipWithoutToken,
  testIdentity, ensureTestLabels
} from './helpers.js';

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

  describe('#list_agents', function listAgentsTool() {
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
      const result = await tools.list_agents.exec({}, ctx);
      assert.ok(result.content[0].text.includes(agent.identity.name));
      assert.ok(result.content[0].text.includes('action'));
      assert.ok(result.content[0].text.includes('spawned'));

      await orch.kill(agent.identity.name);
    });
  });

  describe('#health_check', function healthCheckTool() {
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
      const result = await tools.health_check.exec({ name: agent.identity.name }, ctx);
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
      const result = await tools.health_check.exec({}, ctx);
      const parsed = JSON.parse(result.content[0].text);
      assert.ok(Array.isArray(parsed));
      assert.equal(parsed.length, 2);

      await orch.kill(a1.identity.name);
      await orch.kill(a2.identity.name);
    });
  });

  describe('#shutdown_agent', function shutdownTool() {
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
      const result = await tools.shutdown_agent.exec({ name: agent.identity.name }, ctx);
      assert.ok(result.content[0].text.includes('shut down'));

      const loaded = await storage.load(sid, agent.identity.name);
      assert.equal(loaded.state, 'dormant');
    });
  });

  describe('#force_kill', function forceKillTool() {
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
      const result = await tools.force_kill.exec({ name: agent.identity.name }, ctx);
      assert.ok(result.content[0].text.includes('force killed'));

      const loaded = await storage.load(sid, agent.identity.name);
      assert.equal(loaded.state, 'dormant');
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

    it('shows awaiting_human PRs from real storage', async function teamStatusGated() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      await storage.init('test-gated');
      await storage.save('test-gated', 'opt-0', {
        identity: { name: 'opt-0' },
        state: 'awaiting_human',
        reviewers: ['alice'],
        gatedAt: new Date(Date.now() - 120000).toISOString()
      });

      const ctx = { orchestrator: orch, hub: null, storage, repo: 'owner/repo' };
      const result = await tools.team_status.exec({}, ctx);
      assert.ok(result.content[0].text.includes('Awaiting human review'));
      assert.ok(result.content[0].text.includes('opt-0'));
      assert.ok(result.content[0].text.includes('alice'));
    });

    it('shows GitHub issue and PR counts (real GitHub)', async function showsGithubData(t) {
      if (skipWithoutToken(t)) return;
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
      assert.ok(result.content[0].text.includes('bootstrap'),
        'should tell the user to run bootstrap first');
    });
  });

  // ── Gate tool ──────────────────────────────────────────

  describe('#gate', function gateTool() {
    let tmpDir;
    let storage;

    beforeEach(async function setup() {
      tmpDir = await mkdtemp(join(tmpdir(), 'loreli-gt-'));
      storage = new Storage({ home: tmpDir });
    });

    afterEach(async function teardown() {
      await rm(tmpDir, { recursive: true, force: true });
    });

    it('returns no-op for auto merge when no reviewers (real GitHub)', async function gateAutoMerge(t) {
      if (skipWithoutToken(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const ctx = { orchestrator: orch, review: new ReviewWorkflow(orch, hub), config: null, hub, storage, sessionId: null };
      const result = await tools.gate.exec({ repo: TEST_REPO, pr: 1 }, ctx);
      const text = result.content[0].text;
      assert.ok(text.includes('auto') || text.includes('No reviewers'));
    });

    it('persists gate state to storage (real GitHub)', async function gateStorage(t) {
      if (skipWithoutToken(t)) return;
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
      config.merge({ reviewers: ['akazemier-godaddy'] });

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
        const result = await tools.gate.exec({ repo: TEST_REPO, pr: pr.number }, ctx);
        assert.ok(result.content[0].text.includes('gated'));

        const loaded = await storage.load(sid, agent.identity.name);
        assert.equal(loaded.state, 'awaiting_human');
        assert.ok(loaded.gatedAt);
      } catch (err) {
        assert.ok(
          err.message.includes('Review cannot be requested') ||
          err.message.includes('client identity') ||
          err.message.includes('Not Found'),
          `Unexpected gate error: ${err.message}`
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
      assert.ok(result.content[0].text.includes('bootstrap'));
    });

    it('throws when no planners available (real GitHub)', async function noPlanners(t) {
      if (skipWithoutToken(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { hub, orchestrator: orch, planner: new PlannerWorkflow(orch, hub), boardId: null };
      await assert.rejects(
        () => tools.start_planning.exec({ repo: TEST_REPO, objective: 'test' }, ctx),
        { message: /No planner/ }
      );
    });

    it('dispatches to planner agents (real GitHub)', async function dispatchPlanner(t) {
      if (skipWithoutToken(t)) return;
      if (await skipWithoutBackends(t, backends)) return;

      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: registry,
        backendRegistry: backends, storage
      });

      const agent = await createAgent(backends, registry, 'planner', 'anthropic');
      await orch.spawn(agent);

      const ctx = { hub, orchestrator: orch, planner: new PlannerWorkflow(orch, hub), boardId: null };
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
      assert.ok(result.content[0].text.includes('bootstrap'));
    });

    it('throws when no action agents (real GitHub)', async function noActions(t) {
      if (skipWithoutToken(t)) return;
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

  // ── Escalate tool ──────────────────────────────────────

  describe('#escalate', function escalateTool() {
    it('returns error when hub not initialized', async function noHub() {
      const ctx = { hub: null, boardId: null };
      const result = await tools.escalate.exec(
        { title: 'T', body: 'B', repo: 'owner/repo' }, ctx
      );
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('bootstrap'));
    });

    it('returns error when planner not initialized', async function noPlanner() {
      const ctx = { hub: createHub(), planner: null };
      const result = await tools.escalate.exec(
        { title: 'T', body: 'B', repo: 'owner/repo' }, ctx
      );
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('Planner'));
    });

    it('creates a draft on the project board (real GitHub)', async function escalateCreates(t) {
      if (skipWithoutToken(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: new Registry(),
        backendRegistry: new BackendRegistry(), storage: new Storage()
      });
      const planner = new PlannerWorkflow(orch, hub);
      const ctx = { hub, planner, clientIdentity: testIdentity() };
      const result = await tools.escalate.exec(
        { title: `escalation-test-${Date.now()}`, body: 'Test escalation', repo: TEST_REPO },
        ctx
      );
      assert.ok(result.content[0].text.includes('Escalated'));
    });

    it('returns error when no identity available', async function escalateNoIdentity(t) {
      if (skipWithoutToken(t)) return;
      const hub = createHub();
      const orch = new Orchestrator({
        hub, identityRegistry: new Registry(),
        backendRegistry: new BackendRegistry(), storage: new Storage()
      });
      const planner = new PlannerWorkflow(orch, hub);
      const ctx = { hub, planner, clientIdentity: null };
      const result = await tools.escalate.exec(
        { title: 'Test', body: 'Test', repo: TEST_REPO },
        ctx
      );
      assert.ok(result.isError);
      assert.ok(result.content[0].text.includes('identity'));
    });
  });

  // ── Watch tool ─────────────────────────────────────────

  describe('#watch', function watchTool() {
    it('returns feedback when human comments exist (real GitHub)', async function watchFeedback(t) {
      if (skipWithoutToken(t)) return;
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
        repo: 'owner/repo',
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

    it('ensures model-specific labels when adding (real GitHub)', async function ensuresLabels(t) {
      if (skipWithoutToken(t)) return;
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
      assert.ok(names.some(function provider(l) { return l.startsWith('provider:'); }));

      // Clean up all agents
      for (const name of [...orch.agents.keys()]) {
        await orch.kill(name);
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

    it('gate rejects non-positive PR number', async function gateBadPr() {
      await assert.rejects(
        () => tools.gate.exec({ repo: 'owner/repo', pr: 0 }, {}),
        { message: /positive number/ }
      );
    });

    it('watch rejects non-positive PR number', async function watchBadPr() {
      await assert.rejects(
        () => tools.watch.exec({ repo: 'owner/repo', pr: -1, since: '2026-01-01' }, {}),
        { message: /positive number/ }
      );
    });

    it('add_agent rejects invalid provider', async function addBadProvider() {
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

    it('shutdown_agent rejects invalid name', async function shutdownBadName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, storage };
      await assert.rejects(
        () => tools.shutdown_agent.exec({ name: 'bad name with spaces!' }, ctx),
        { message: /Invalid agent name/ }
      );
    });

    it('force_kill rejects invalid name', async function killBadName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch, storage };
      await assert.rejects(
        () => tools.force_kill.exec({ name: '' }, ctx),
        { message: /Agent name is required/ }
      );
    });

    it('health_check rejects invalid name when provided', async function healthBadName() {
      const orch = new Orchestrator({
        hub: null, identityRegistry: registry,
        backendRegistry: backends, storage
      });
      const ctx = { orchestrator: orch };
      await assert.rejects(
        () => tools.health_check.exec({ name: '../../../etc/passwd' }, ctx),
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

    it('escalate rejects invalid repo format', async function escalateBadRepo() {
      await assert.rejects(
        () => tools.escalate.exec({ repo: '', title: 'x', body: 'y' }, {}),
        { message: /Repository is required/ }
      );
    });

    it('bootstrap rejects invalid repo format', async function bootstrapBadRepo() {
      await assert.rejects(
        () => tools.bootstrap.exec({ repo: 'noslash' }, {}),
        { message: /Invalid repository format/ }
      );
    });

    it('bootstrap rejects invalid theme', async function bootstrapBadTheme() {
      await assert.rejects(
        () => tools.bootstrap.exec({ repo: 'owner/repo', theme: 'naruto' }, {}),
        { message: /Invalid theme/ }
      );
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
