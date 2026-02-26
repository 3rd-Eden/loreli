import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  CliAgent, ClaudeBackend, CodexBackend, CursorBackend, BackendRegistry
} from '../src/index.js';
import { prepare, MCP_JSON, CODEX_TOML } from 'loreli/workspace';

describe('loreli/agent scaffold', function scaffoldSuite() {
  describe('CliAgent.scaffold()', function baseSuite() {
    it('returns null by default', function returnsNull() {
      assert.equal(CliAgent.scaffold(), null);
    });
  });

  describe('ClaudeBackend.scaffold()', function claudeSuite() {
    it('returns descriptor with .mcp.json config', function hasConfig() {
      const desc = ClaudeBackend.scaffold();
      assert.ok(desc.configs.length === 1);
      assert.equal(desc.configs[0].path, '.mcp.json');
      assert.equal(desc.configs[0].format, 'json');
      assert.equal(desc.configs[0].marker, 'loreli');
    });

    it('config content includes loreli MCP server entry', function hasLoreli() {
      const desc = ClaudeBackend.scaffold();
      const parsed = JSON.parse(desc.configs[0].content);
      assert.ok(parsed.mcpServers?.loreli);
      assert.equal(parsed.mcpServers.loreli.command, 'npx');
    });

    it('injects ${GITHUB_TOKEN} interpolation ref when context has token', function tokenRef() {
      const ctx = { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_test' };
      const desc = ClaudeBackend.scaffold(ctx);
      const parsed = JSON.parse(desc.configs[0].content);
      assert.equal(parsed.mcpServers.loreli.env.GITHUB_TOKEN, '${GITHUB_TOKEN}');
      assert.ok(!desc.configs[0].content.includes('ghp_test'),
        'literal token must not appear in config content');
    });

    it('injects session env vars when context provided', function sessionEnv() {
      const ctx = { session: 's1', agent: 'a1', repo: 'o/r' };
      const desc = ClaudeBackend.scaffold(ctx);
      const parsed = JSON.parse(desc.configs[0].content);
      assert.equal(parsed.mcpServers.loreli.env.LORELI_SESSION, 's1');
      assert.equal(parsed.mcpServers.loreli.env.LORELI_AGENT, 'a1');
    });

    it('returns PreToolUse hooks for deny.sh and protect.sh', function hasHooks() {
      const desc = ClaudeBackend.scaffold();
      assert.equal(desc.hooks.length, 2);

      const deny = desc.hooks.find(function isDeny(h) { return h.marker === 'deny.sh'; });
      assert.ok(deny);
      assert.equal(deny.path, '.claude/settings.local.json');
      assert.equal(deny.key, 'PreToolUse');
      assert.equal(deny.entry.matcher, 'Bash');

      const protect = desc.hooks.find(function isProtect(h) { return h.marker === 'protect.sh'; });
      assert.ok(protect);
      assert.equal(protect.entry.matcher, 'Write|Edit|MultiEdit');
    });

    it('has empty files array', function noFiles() {
      const desc = ClaudeBackend.scaffold();
      assert.deepEqual(desc.files, []);
    });
  });

  describe('CursorBackend.scaffold()', function cursorSuite() {
    it('returns descriptor with .mcp.json and .cursor/mcp.json configs', function hasConfig() {
      const desc = CursorBackend.scaffold();
      assert.ok(desc.configs.length === 2);

      const root = desc.configs.find(function isRoot(c) { return c.path === '.mcp.json'; });
      assert.ok(root);
      assert.equal(root.format, 'json');

      const cursor = desc.configs.find(function isCursor(c) { return c.path === '.cursor/mcp.json'; });
      assert.ok(cursor);
      assert.equal(cursor.format, 'json');
    });

    it('uses interpolation plus envFile fallback when context has token', function envFallbacks() {
      const ctx = { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_test' };
      const desc = CursorBackend.scaffold(ctx);
      const cursor = desc.configs.find(function isCursor(c) { return c.path === '.cursor/mcp.json'; });
      const parsed = JSON.parse(cursor.content);
      assert.equal(parsed.mcpServers.loreli.envFile, '.git/loreli.env');
      assert.ok(!Object.hasOwn(parsed.mcpServers.loreli.env ?? {}, 'GITHUB_TOKEN'),
        'cursor-agent does not expand ${env:GITHUB_TOKEN} — token must rely on envFile, not env interpolation');
      assert.ok(!cursor.content.includes('ghp_test'),
        'literal token must not appear in config content');
    });

    it('declares .git/loreli.env file when context has token', function declaresEnvFile() {
      const ctx = { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_secure' };
      const desc = CursorBackend.scaffold(ctx);
      assert.equal(desc.files.length, 1);
      assert.equal(desc.files[0].path, '.git/loreli.env');
      assert.ok(desc.files[0].content.includes('GITHUB_TOKEN=ghp_secure'));
      assert.equal(desc.files[0].mode, 0o600);
    });

    it('has no files when context has no token', function noFilesWithoutToken() {
      const desc = CursorBackend.scaffold({ session: 's1', agent: 'a1', repo: 'o/r' });
      assert.deepEqual(desc.files, []);
    });

    it('returns beforeShellExecution hook for deny.sh', function hasHook() {
      const desc = CursorBackend.scaffold();
      assert.equal(desc.hooks.length, 1);
      assert.equal(desc.hooks[0].path, '.cursor/hooks.json');
      assert.equal(desc.hooks[0].key, 'beforeShellExecution');
      assert.equal(desc.hooks[0].marker, 'deny.sh');
      assert.ok(desc.hooks[0].defaults.version === 1);
    });

    it('hook matcher includes dangerous commands and denied list', function matcherCoverage() {
      const ctx = { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] };
      const desc = CursorBackend.scaffold(ctx);
      const matcher = desc.hooks[0].entry.matcher;
      assert.ok(matcher.includes('gh'), 'should include denied gh');
      assert.ok(matcher.includes('curl'), 'should include denied curl');
      assert.ok(matcher.includes('git'), 'should include dangerous git');
      assert.ok(matcher.includes('rm'), 'should include dangerous rm');
    });
  });

  describe('CodexBackend.scaffold()', function codexSuite() {
    it('returns descriptor with .mcp.json and .codex/config.toml configs', function hasConfig() {
      const desc = CodexBackend.scaffold();
      assert.ok(desc.configs.length === 2);

      const root = desc.configs.find(function isRoot(c) { return c.path === '.mcp.json'; });
      assert.ok(root);
      assert.equal(root.format, 'json');

      const codex = desc.configs.find(function isCodex(c) { return c.path === '.codex/config.toml'; });
      assert.ok(codex);
      assert.equal(codex.format, 'toml');
      assert.equal(codex.marker, 'mcp_servers.loreli');
    });

    it('config includes loreli MCP server entry', function hasLoreli() {
      const desc = CodexBackend.scaffold();
      const codex = desc.configs.find(function isCodex(c) { return c.path === '.codex/config.toml'; });
      assert.ok(codex.content.includes('mcp_servers.loreli'));
      assert.ok(codex.content.includes('npx'));
    });

    it('includes env_vars forwarding when context provided', function envVars() {
      const ctx = { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_test' };
      const desc = CodexBackend.scaffold(ctx);
      const codex = desc.configs.find(function isCodex(c) { return c.path === '.codex/config.toml'; });
      assert.ok(codex.content.includes('env_vars = ["GITHUB_TOKEN"]'));
      assert.ok(!codex.content.includes('ghp_test'),
        'literal token must not appear in TOML');
    });

    it('has no hooks', function noHooks() {
      const desc = CodexBackend.scaffold();
      assert.deepEqual(desc.hooks, []);
    });

    it('has no files', function noFiles() {
      const desc = CodexBackend.scaffold();
      assert.deepEqual(desc.files, []);
    });
  });

  describe('BackendRegistry#scaffoldAll()', function scaffoldAllSuite() {
    it('collects descriptors from all registered backends', function collectsAll() {
      const reg = new BackendRegistry();
      reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
      reg.register('cursor', CursorBackend, { provider: 'multi' });
      reg.register('codex', CodexBackend, { provider: 'openai' });

      const descs = reg.scaffoldAll();
      assert.equal(descs.length, 3);

      const paths = descs.flatMap(function configPaths(d) {
        return d.configs.map(function path(c) { return c.path; });
      });
      assert.ok(paths.includes('.mcp.json'));
      assert.ok(paths.includes('.cursor/mcp.json'));
      assert.ok(paths.includes('.codex/config.toml'));
    });

    it('skips backends without scaffold method', function skipsNull() {
      const reg = new BackendRegistry();
      reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
      reg.register('noscaffold', CliAgent, { provider: 'test' });

      const descs = reg.scaffoldAll();
      assert.equal(descs.length, 1, 'should only include backends that return non-null');
    });

    it('passes context through to each backend scaffold()', function passesContext() {
      const reg = new BackendRegistry();
      reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
      reg.register('codex', CodexBackend, { provider: 'openai' });

      const ctx = { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_tok' };
      const descs = reg.scaffoldAll(ctx);

      const claudeContent = JSON.parse(descs[0].configs[0].content);
      assert.equal(claudeContent.mcpServers.loreli.env.LORELI_SESSION, 's1');

      assert.ok(descs[1].configs[0].content.includes('LORELI_SESSION'));
    });
  });

  describe('BackendRegistry#configPaths()', function configPathsSuite() {
    it('returns unique config paths from all backends', function uniquePaths() {
      const reg = new BackendRegistry();
      reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
      reg.register('cursor', CursorBackend, { provider: 'multi' });
      reg.register('codex', CodexBackend, { provider: 'openai' });

      const paths = reg.configPaths();
      assert.equal(paths.length, 3);
      assert.ok(paths.some(function isMcp(p) { return p.path === '.mcp.json'; }));
      assert.ok(paths.some(function isCursor(p) { return p.path === '.cursor/mcp.json'; }));
      assert.ok(paths.some(function isCodex(p) { return p.path === '.codex/config.toml'; }));
    });

    it('deduplicates paths when multiple backends share a path', function deduplicates() {
      const reg = new BackendRegistry();
      reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
      reg.register('claude2', ClaudeBackend, { provider: 'anthropic' });

      const paths = reg.configPaths();
      assert.equal(paths.length, 1, 'same path should not be duplicated');
    });
  });

  describe('prepare() with backend descriptors', function prepareWithDescriptors() {
    let root;

    it('writes configs from descriptors instead of legacy defaults', async function writesFromDescriptors() {
      root = await mkdtemp(join(tmpdir(), 'loreli-scaffold-test-'));
      try {
        const cwd = join(root, 'descriptor-test');
        const ctx = { session: 's1', agent: 'a1', repo: 'o/r' };

        const reg = new BackendRegistry();
        reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
        reg.register('cursor', CursorBackend, { provider: 'multi' });
        reg.register('codex', CodexBackend, { provider: 'openai' });

        const descriptors = reg.scaffoldAll(ctx);
        await prepare(cwd, ctx, descriptors);

        const mcpJson = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
        assert.equal(mcpJson.mcpServers.loreli.env.LORELI_SESSION, 's1');
        assert.equal(mcpJson.mcpServers.loreli.env.GITHUB_TOKEN, '${GITHUB_TOKEN}');

        const cursorJson = JSON.parse(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8'));
        assert.equal(cursorJson.mcpServers.loreli.envFile, '.git/loreli.env');
        assert.ok(!Object.hasOwn(cursorJson.mcpServers.loreli.env ?? {}, 'GITHUB_TOKEN'),
          'cursor scaffold must not include GITHUB_TOKEN in env — relies on envFile only');

        const toml = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
        assert.ok(toml.includes('LORELI_SESSION'));
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('merges hooks from descriptors', async function mergesHooks() {
      root = await mkdtemp(join(tmpdir(), 'loreli-scaffold-test-'));
      try {
        const cwd = join(root, 'hooks-test');
        const ctx = { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] };

        const reg = new BackendRegistry();
        reg.register('claude', ClaudeBackend, { provider: 'anthropic' });
        reg.register('cursor', CursorBackend, { provider: 'multi' });

        const descriptors = reg.scaffoldAll(ctx);
        await prepare(cwd, ctx, descriptors);

        const claude = JSON.parse(await readFile(join(cwd, '.claude', 'settings.local.json'), 'utf8'));
        assert.ok(claude.hooks.PreToolUse.length >= 2, 'should have deny + protect hooks');

        const cursor = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
        assert.ok(cursor.hooks.beforeShellExecution.length >= 1);
        assert.ok(cursor.hooks.beforeShellExecution[0].matcher.includes('gh'));
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('always writes deny.sh and protect.sh regardless of descriptors', async function alwaysSecurity() {
      root = await mkdtemp(join(tmpdir(), 'loreli-scaffold-test-'));
      try {
        const cwd = join(root, 'security-test');
        const ctx = { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] };

        await prepare(cwd, ctx, []);

        const deny = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
        assert.ok(deny.includes('#!/bin/bash'));

        const protect = await readFile(join(cwd, '.loreli', 'protect.sh'), 'utf8');
        assert.ok(protect.includes('#!/bin/bash'));

        const secretlintrc = await readFile(join(cwd, '.secretlintrc.json'), 'utf8');
        assert.ok(secretlintrc.includes('secretlint-rule-preset-recommend'));
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('empty descriptors array produces no config files', async function emptyDescriptors() {
      root = await mkdtemp(join(tmpdir(), 'loreli-scaffold-test-'));
      try {
        const cwd = join(root, 'empty-desc');
        await prepare(cwd, null, []);

        let mcpExists = true;
        try { await stat(join(cwd, '.mcp.json')); } catch { mcpExists = false; }
        assert.equal(mcpExists, false, '.mcp.json should not exist with empty descriptors');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
