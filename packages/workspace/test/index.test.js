import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

import { prepare, pathFor, create, clean, MCP_JSON, CODEX_TOML, ENTRY, CONFIGS } from '../src/index.js';

describe('loreli/workspace', function loreliWorkspace() {
  let root;

  beforeEach(async function setup() {
    root = await mkdtemp(join(tmpdir(), 'loreli-workspace-test-'));
  });

  afterEach(async function teardown() {
    await rm(root, { recursive: true, force: true });
  });

  describe('#prepare', function prepareSuite() {
    it('creates MCP config files in the target directory', async function createConfigs() {
      const cwd = join(root, 'agent-workspace');
      await prepare(cwd);

      const mcpJson = await readFile(join(cwd, '.mcp.json'), 'utf8');
      assert.ok(mcpJson.includes('loreli'), '.mcp.json should reference loreli');

      const cursorJson = await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8');
      assert.ok(cursorJson.includes('loreli'), '.cursor/mcp.json should reference loreli');

      const codexToml = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
      assert.ok(codexToml.includes('loreli'), '.codex/config.toml should reference loreli');
    });

    it('is idempotent — second call does not error', async function idempotent() {
      const cwd = join(root, 'idempotent');
      await prepare(cwd);
      await prepare(cwd);

      // Files should still exist and be valid
      const mcpJson = await readFile(join(cwd, '.mcp.json'), 'utf8');
      assert.ok(mcpJson.includes('loreli'));
    });

    it('does not overwrite existing config files', async function noOverwrite() {
      const cwd = join(root, 'existing');
      await prepare(cwd);

      // Read original content
      const original = await readFile(join(cwd, '.mcp.json'), 'utf8');

      // Call prepare again
      await prepare(cwd);

      // Content should be identical
      const after = await readFile(join(cwd, '.mcp.json'), 'utf8');
      assert.equal(after, original);
    });

    it('creates nested directories as needed', async function nestedDirs() {
      const cwd = join(root, 'deep', 'nested', 'path');
      await prepare(cwd);

      const s = await stat(cwd);
      assert.ok(s.isDirectory());
    });
  });

  describe('#pathFor', function pathForSuite() {
    it('returns a deterministic path for a given agent name', function deterministicPath() {
      const p = pathFor('optimus-0');
      assert.equal(typeof p, 'string');
      assert.ok(p.includes('loreli-optimus-0'));
    });

    it('returns the same path for the same name', function sameNameSamePath() {
      assert.equal(pathFor('agent-1'), pathFor('agent-1'));
    });

    it('returns different paths for different names', function differentNames() {
      assert.notEqual(pathFor('agent-1'), pathFor('agent-2'));
    });

    it('respects custom root directory', function customRoot() {
      const p = pathFor('optimus-0', '/var/workspaces');
      assert.ok(p.startsWith('/var/workspaces'));
      assert.ok(p.includes('loreli-optimus-0'));
    });

    it('uses /tmp as default root', function defaultRoot() {
      const p = pathFor('test-agent');
      assert.ok(p.startsWith('/tmp'));
    });
  });

  describe('#create', function createSuite() {
    let bareRepo;

    beforeEach(async function setupRepo() {
      // Create a bare git repo to serve as the worktree source
      bareRepo = join(root, 'repo.git');
      execFileSync('git', ['init', '--bare', bareRepo]);

      // Create an initial commit so branches can be created
      const workdir = join(root, 'init-workdir');
      execFileSync('git', ['clone', bareRepo, workdir]);
      execFileSync('git', ['-C', workdir, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', workdir, 'push', 'origin', 'main']);
    });

    it('creates a git worktree for the agent', async function createWorktree() {
      const cwd = await create(bareRepo, 'main', 'optimus-0', root);

      const s = await stat(cwd);
      assert.ok(s.isDirectory(), 'Worktree directory should exist');

      // Verify it's a git worktree
      const gitDir = execFileSync('git', ['-C', cwd, 'rev-parse', '--git-dir'], { encoding: 'utf8' }).trim();
      assert.ok(gitDir.length > 0, 'Should be a valid git directory');
    });

    it('scaffolds MCP configs in the worktree', async function configsInWorktree() {
      const cwd = await create(bareRepo, 'main', 'optimus-0', root);

      const mcpJson = await readFile(join(cwd, '.mcp.json'), 'utf8');
      assert.ok(mcpJson.includes('loreli'), 'Worktree should have .mcp.json');
    });

    it('returns the worktree path', async function returnsPath() {
      const cwd = await create(bareRepo, 'main', 'agent-1', root);
      assert.equal(cwd, pathFor('agent-1', root));
    });
  });

  describe('#clean', function cleanSuite() {
    it('removes the workspace directory', async function removesDir() {
      const cwd = join(root, 'loreli-cleanup-agent');
      await prepare(cwd);

      await clean('cleanup-agent', root);

      await assert.rejects(
        stat(cwd),
        { code: 'ENOENT' },
        'Directory should no longer exist'
      );
    });

    it('does not error when directory does not exist', async function missingDir() {
      // Should not throw
      await clean('nonexistent-agent', root);
    });

    it('cleans git worktree registration when applicable', async function cleanWorktree() {
      // Create a bare repo and worktree
      const bareRepo = join(root, 'cleanup-repo.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const workdir = join(root, 'init-cleanup');
      execFileSync('git', ['clone', bareRepo, workdir]);
      execFileSync('git', ['-C', workdir, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', workdir, 'push', 'origin', 'main']);

      const cwd = await create(bareRepo, 'main', 'wt-agent', root);
      assert.ok((await stat(cwd)).isDirectory());

      await clean('wt-agent', root);

      await assert.rejects(
        stat(cwd),
        { code: 'ENOENT' },
        'Worktree directory should be removed'
      );
    });
  });

  describe('template constants', function templateConstants() {
    it('MCP_JSON is valid JSON containing loreli', function validMcpJson() {
      const parsed = JSON.parse(MCP_JSON);
      assert.ok(parsed.mcpServers?.loreli);
      assert.equal(parsed.mcpServers.loreli.command, 'npx');
      assert.deepEqual(parsed.mcpServers.loreli.args, ['loreli', 'mcp']);
    });

    it('CODEX_TOML contains loreli MCP server section', function validCodexToml() {
      assert.ok(CODEX_TOML.includes('mcp_servers.loreli'));
      assert.ok(CODEX_TOML.includes('npx'));
    });

    it('ENTRY has command and args', function entryShape() {
      assert.equal(ENTRY.command, 'npx');
      assert.deepEqual(ENTRY.args, ['loreli', 'mcp']);
    });

    it('CONFIGS lists all supported config locations', function configsList() {
      assert.ok(Array.isArray(CONFIGS));
      assert.ok(CONFIGS.length >= 3);

      const paths = CONFIGS.map(function p(c) { return c.path; });
      assert.ok(paths.includes('.mcp.json'));
      assert.ok(paths.includes('.cursor/mcp.json'));
      assert.ok(paths.includes('.codex/config.toml'));

      for (const cfg of CONFIGS) {
        assert.ok(cfg.format === 'json' || cfg.format === 'toml');
        assert.equal(typeof cfg.marker, 'string');
      }
    });
  });
});
