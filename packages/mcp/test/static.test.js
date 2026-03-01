/**
 * Static file, tool aggregation, and startup hydration tests — no GitHub, no mocks.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaults } from 'loreli/config';
import { Storage } from 'loreli/session';
import { createTmpDir } from './helpers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('instructions.md', function instructionsFile() {
  it('exists and contains orchestration guidance', async function hasGuidance() {
    const content = await readFile(join(__dirname, '..', 'instructions.md'), 'utf8');
    assert.ok(content.includes('Loreli'));
    assert.ok(content.includes('GitHub'));
  });

  it('contains agent tool contract section', async function hasToolContract() {
    const content = await readFile(join(__dirname, '..', 'instructions.md'), 'utf8');
    assert.ok(content.includes('Agent Tool Contract'), 'must have Agent Tool Contract section');
    assert.ok(content.includes('plan'), 'must reference plan tool');
    assert.ok(content.includes('pr'), 'must reference pr tool');
    assert.ok(content.includes('comment'), 'must reference comment tool');
    assert.ok(content.includes('refactor'), 'must reference refactor tool');
    assert.ok(content.includes('Never bypass the tools'), 'must include bypass rule');
    assert.ok(content.includes('Never manage labels manually'), 'must include labels rule');
    assert.ok(content.includes('Flag improvements opportunistically'), 'must include opportunistic refactoring rule');
  });
});

describe('scaffolding templates', function scaffolding() {
  it('provides a default PR template', async function prTemplate() {
    const content = await readFile(join(__dirname, '..', 'scaffolding', 'pull-request.md'), 'utf8');
    assert.ok(content.includes('Summary'));
  });

  it('provides YAML-based issue form templates', async function issueTemplate() {
    const dir = join(__dirname, '..', 'scaffolding', 'ISSUE_TEMPLATE');
    const files = await readdir(dir);
    assert.ok(files.includes('loreli.yml'), 'Expected loreli.yml in ISSUE_TEMPLATE');

    const form = await readFile(join(dir, 'loreli.yml'), 'utf8');
    assert.ok(form.includes('name:'));
    assert.ok(form.includes('labels: ["loreli"]'));
    assert.ok(form.includes('Acceptance Criteria'));
    assert.ok(form.includes('Testing Strategy'));
  });

  it('provides a default loreli.yml config scaffold', async function loreliYml() {
    const content = await readFile(join(__dirname, '..', 'scaffolding', 'loreli.yml'), 'utf8');
    assert.ok(content.includes('theme:'));
    assert.ok(content.includes('reviewers:'));
    assert.ok(content.includes('merge:'));
    assert.ok(content.includes('pr:'), 'Expected PR quality-gate section in loreli.yml scaffold');
    assert.ok(content.includes('command: npm test'), 'Expected default validation command in loreli.yml scaffold');
    assert.ok(content.includes('enabled: true'), 'Expected self-review default enabled in loreli.yml scaffold');
  });

  it('lists every top-level config section from loreli/config defaults', async function fullTopLevelSurface() {
    const content = await readFile(join(__dirname, '..', 'scaffolding', 'loreli.yml'), 'utf8');
    for (const key of Object.keys(defaults)) {
      const pattern = new RegExp(`^\\s*#?\\s*${key}:`, 'm');
      assert.ok(pattern.test(content), `Expected loreli.yml scaffold to include top-level key "${key}"`);
    }
  });

  it('uses human-readable duration literals in scaffold timeout fields', async function readableDurations() {
    const content = await readFile(join(__dirname, '..', 'scaffolding', 'loreli.yml'), 'utf8');
    assert.ok(content.includes('timeout: 3d'), 'Expected hitl timeout to use a readable duration');
    assert.ok(content.includes('stall: 10m'), 'Expected stall timeout to use a readable duration');
    assert.ok(content.includes('shutdown: 1m'), 'Expected shutdown timeout to use a readable duration');
    assert.ok(content.includes('poll: 2s'), 'Expected poll timeout to use a readable duration');
    assert.ok(content.includes('rapidDeath: 15s'), 'Expected rapidDeath timeout to use a readable duration');
    assert.ok(content.includes('interval: 1m'), 'Expected watch interval to use a readable duration');
    assert.ok(content.includes('cooldown: 30s'), 'Expected scaling cooldown to use a readable duration');
    assert.ok(content.includes('timeout: 5m'), 'Expected proofOfLife timeout to use a readable duration');
    assert.ok(content.includes('retention: 12h'), 'Expected cleanup retention to use a readable duration');
  });

  it('provides MCP config templates for claude/cursor/codex', async function mcpConfigTemplates() {
    const root = join(__dirname, '..', 'scaffolding', 'mcp-configs');
    const claude = await readFile(join(root, '.mcp.json'), 'utf8');
    const cursor = await readFile(join(root, '.cursor', 'mcp.json'), 'utf8');
    const codex = await readFile(join(root, '.codex', 'config.toml'), 'utf8');

    assert.ok(claude.includes('"loreli"'), 'Expected loreli entry in .mcp.json scaffold');
    assert.ok(cursor.includes('"loreli"'), 'Expected loreli entry in .cursor/mcp.json scaffold');
    assert.ok(codex.includes('[mcp_servers.loreli]'), 'Expected loreli section in .codex/config.toml scaffold');

    const claudeJson = JSON.parse(claude);
    assert.equal(
      claudeJson.mcpServers?.loreli?.env?.GITHUB_TOKEN,
      '${GITHUB_TOKEN}',
      'Claude scaffold should reference ${GITHUB_TOKEN} instead of a literal token'
    );

    const cursorJson = JSON.parse(cursor);
    assert.equal(
      cursorJson.mcpServers?.loreli?.env?.GITHUB_TOKEN,
      '${env:GITHUB_TOKEN}',
      'Cursor scaffold should reference ${env:GITHUB_TOKEN} instead of a literal token'
    );
  });

  it('keeps codex token forwarding in the static scaffold', async function codexEnvVarsScaffold() {
    /**
     * TTD regression guard:
     * start() scaffolds `.codex/config.toml` into target repos. If this
     * template ever drops env_vars forwarding, `npx loreli tools context`
     * fails in Codex because the spawned MCP server cannot receive
     * `GITHUB_TOKEN` from the parent process.
     *
     * This test exists to make that contract explicit and difficult to
     * remove during future refactors.
     */
    const root = join(__dirname, '..', 'scaffolding', 'mcp-configs');
    const codex = await readFile(join(root, '.codex', 'config.toml'), 'utf8');

    assert.ok(codex.includes('env_vars = ["GITHUB_TOKEN"]'),
      'Expected codex scaffold to forward GITHUB_TOKEN via env_vars');
  });
});

describe('tool aggregation', function toolAggregation() {
  it('exports all tools from the index', async function allToolsTest() {
    const { allTools } = await import('../src/tools/index.js');
    const tools = allTools();
    assert.ok(Object.hasOwn(tools, 'start'));
    assert.ok(Object.hasOwn(tools, 'environment'));
    assert.ok(Object.hasOwn(tools, 'add_agent'));
    assert.ok(Object.hasOwn(tools, 'team_status'));
    assert.ok(Object.hasOwn(tools, 'hitl'));
    assert.ok(Object.hasOwn(tools, 'watch'));
    // Agent tools (consolidated)
    assert.ok(Object.hasOwn(tools, 'plan'));
    assert.ok(Object.hasOwn(tools, 'pr'));
    assert.ok(Object.hasOwn(tools, 'comment'));
    assert.ok(Object.hasOwn(tools, 'agents'));
    assert.ok(Object.hasOwn(tools, 'stop'));
    assert.ok(Object.hasOwn(tools, 'refactor'));
    // Removed tools (consolidated)
    assert.ok(!Object.hasOwn(tools, 'propose'), 'propose → plan');
    assert.ok(!Object.hasOwn(tools, 'escalate'), 'escalate → plan');
    assert.ok(!Object.hasOwn(tools, 'list_agents'), 'list_agents → agents');
    assert.ok(!Object.hasOwn(tools, 'health_check'), 'health_check → agents');
    assert.ok(!Object.hasOwn(tools, 'shutdown_agent'), 'shutdown_agent → stop');
    assert.ok(!Object.hasOwn(tools, 'force_kill'), 'force_kill → stop');
  });
});

describe('startup hydration', function startupHydration() {
  let tmpDir;
  let savedSession;
  let savedAgent;
  let savedRepo;

  before(async function setup() {
    tmpDir = await createTmpDir('loreli-hydrate-');

    // Save existing env vars
    savedSession = process.env.LORELI_SESSION;
    savedAgent = process.env.LORELI_AGENT;
    savedRepo = process.env.LORELI_REPO;
  });

  after(async function teardown() {
    // Restore env vars
    if (savedSession === undefined) delete process.env.LORELI_SESSION;
    else process.env.LORELI_SESSION = savedSession;
    if (savedAgent === undefined) delete process.env.LORELI_AGENT;
    else process.env.LORELI_AGENT = savedAgent;
    if (savedRepo === undefined) delete process.env.LORELI_REPO;
    else process.env.LORELI_REPO = savedRepo;

    await rm(tmpDir, { recursive: true, force: true });
  });

  it('hydrates ctx from storage when LORELI_SESSION and LORELI_AGENT are set', async function hydratesCtx() {
    // Prepare storage with agent session data
    const storage = new Storage({ home: tmpDir });
    await storage.init('hydrate-test');
    await storage.save('hydrate-test', 'optimus-0', {
      identity: { name: 'optimus-0', provider: 'openai', faction: 'autobots', model: 'gpt-5', theme: 'transformers', instance: 0 },
      role: 'action',
      repo: 'owner/repo',
      task: { type: 'review_pr', pr: 42 },
      claimedIssue: 7
    });

    // Set env vars to simulate agent MCP server startup
    process.env.LORELI_SESSION = 'hydrate-test';
    process.env.LORELI_AGENT = 'optimus-0';
    process.env.LORELI_REPO = 'owner/repo';

    const { Loreli } = await import('../src/index.js');
    const loreli = new Loreli({ home: tmpDir });
    await loreli.prepared;

    assert.equal(loreli.ctx.repo, 'owner/repo', 'ctx.repo should be hydrated');
    assert.equal(loreli.ctx.agentName, 'optimus-0', 'ctx.agentName should be hydrated');
    assert.equal(loreli.ctx.sessionId, 'hydrate-test', 'ctx.sessionId should be hydrated');
  });

  it('hydration creates hub when GITHUB_TOKEN is available', async function hydratesHub() {
    // Skip when no token — this test verifies real hub creation
    if (!process.env.GITHUB_TOKEN) {
      return;
    }

    const storage = new Storage({ home: tmpDir });
    await storage.init('hydrate-hub-test');
    await storage.save('hydrate-hub-test', 'megatron-0', {
      identity: { name: 'megatron-0', provider: 'anthropic', faction: 'decepticons', model: 'claude-sonnet', theme: 'transformers', instance: 0 },
      role: 'planner',
      repo: 'owner/repo'
    });

    process.env.LORELI_SESSION = 'hydrate-hub-test';
    process.env.LORELI_AGENT = 'megatron-0';
    process.env.LORELI_REPO = 'owner/repo';

    const { Loreli } = await import('../src/index.js');
    const loreli = new Loreli({ home: tmpDir });
    await loreli.prepared;

    assert.ok(loreli.ctx.hub, 'ctx.hub should be created during agent hydration when GITHUB_TOKEN is set');
  });

  it('hydration reads token from .git/loreli.env when GITHUB_TOKEN env is absent', async function hydratesFromEnvFile() {
    if (!process.env.GITHUB_TOKEN) return;

    const realToken = process.env.GITHUB_TOKEN;
    const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { mkdtemp: mkd } = await import('node:fs/promises');
    const { tmpdir: tmp } = await import('node:os');

    const storage = new Storage({ home: tmpDir });
    await storage.init('hydrate-envfile-test');
    await storage.save('hydrate-envfile-test', 'vegeta-0', {
      identity: { name: 'vegeta-0', provider: 'openai', faction: 'decepticons', model: 'gpt-5', theme: 'transformers', instance: 0 },
      role: 'action',
      repo: 'owner/repo'
    });

    const fakeCwd = await mkd(join(tmp(), 'loreli-envfile-test-'));
    mkdirSync(join(fakeCwd, '.git'), { recursive: true });
    writeFileSync(join(fakeCwd, '.git', 'loreli.env'), `GITHUB_TOKEN=${realToken}\n`, { mode: 0o600 });

    const origCwd = process.cwd();
    const origToken = process.env.GITHUB_TOKEN;
    try {
      process.chdir(fakeCwd);
      delete process.env.GITHUB_TOKEN;

      process.env.LORELI_SESSION = 'hydrate-envfile-test';
      process.env.LORELI_AGENT = 'vegeta-0';
      process.env.LORELI_REPO = 'owner/repo';

      const { Loreli } = await import('../src/index.js');
      const loreli = new Loreli({ home: tmpDir });
      await loreli.prepared;

      assert.ok(loreli.ctx.hub,
        'hub must be created from .git/loreli.env when process.env.GITHUB_TOKEN is absent — this is the cursor-agent token delivery path');
    } finally {
      process.chdir(origCwd);
      process.env.GITHUB_TOKEN = origToken;
      rmSync(fakeCwd, { recursive: true, force: true });
    }
  });

  it('does not hydrate when env vars are missing', async function noHydration() {
    delete process.env.LORELI_SESSION;
    delete process.env.LORELI_AGENT;
    delete process.env.LORELI_REPO;

    const { Loreli } = await import('../src/index.js');
    const loreli = new Loreli({ home: tmpDir });
    await loreli.prepared;

    assert.equal(loreli.ctx.agentName, undefined, 'ctx.agentName should not be set');
  });
});
