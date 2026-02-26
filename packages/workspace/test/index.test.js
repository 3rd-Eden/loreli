import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, writeFile, stat, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

import { prepare, pathFor, create, clean, reset, checkout, mirror, prune, MCP_JSON, CODEX_TOML, ENTRY, denyScript, protectScript, claudeHooks, cursorHooks, cursorMatcher } from '../src/index.js';

/**
 * Build minimal scaffolding descriptors for workspace lifecycle tests.
 *
 * These descriptors intentionally include all client-facing MCP config files
 * because branch transitions must preserve generic CLI behavior for agent
 * skills (for example `loreli tools context ...`) after cleanup.
 *
 * @returns {Array<{configs: Array<object>, hooks: Array<object>, files: Array<object>}>}
 */
function lifecycleDescriptors() {
  return [{
    configs: [
      { path: '.mcp.json', content: MCP_JSON, marker: 'loreli', format: 'json' },
      { path: '.cursor/mcp.json', content: MCP_JSON, marker: 'loreli', format: 'json' },
      { path: '.codex/config.toml', content: CODEX_TOML, marker: 'mcp_servers.loreli', format: 'toml' }
    ],
    hooks: [],
    files: []
  }];
}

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

    it('writes env vars into .mcp.json when context is provided', async function contextEnvVars() {
      const cwd = join(root, 'context-agent');
      await prepare(cwd, { session: 'sess-123', agent: 'optimus-0', repo: 'owner/repo' });

      const parsed = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      const env = parsed.mcpServers?.loreli?.env;
      assert.ok(env, '.mcp.json should have env section');
      assert.equal(env.LORELI_SESSION, 'sess-123');
      assert.equal(env.LORELI_AGENT, 'optimus-0');
      assert.equal(env.LORELI_REPO, 'owner/repo');
    });

    it('writes env vars into .cursor/mcp.json when context is provided', async function contextCursorEnvVars() {
      const cwd = join(root, 'context-cursor');
      await prepare(cwd, { session: 's1', agent: 'meg-0', repo: 'o/r' });

      const parsed = JSON.parse(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8'));
      const env = parsed.mcpServers?.loreli?.env;
      assert.ok(env, '.cursor/mcp.json should have env section');
      assert.equal(env.LORELI_SESSION, 's1');
      assert.equal(env.LORELI_AGENT, 'meg-0');
      assert.equal(env.LORELI_REPO, 'o/r');
    });

    it('overwrites .mcp.json when context is provided on a pre-existing workspace', async function overwriteWithContext() {
      const cwd = join(root, 'overwrite-agent');

      // First prepare: static (no context) — simulates leftover from prior run
      await prepare(cwd);
      const before = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      assert.equal(before.mcpServers.loreli.env, undefined, 'should start without env');

      // Second prepare: with context — should overwrite
      await prepare(cwd, { session: 'new-session', agent: 'new-agent', repo: 'o/r' });
      const after = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      assert.equal(after.mcpServers.loreli.env.LORELI_SESSION, 'new-session', '.mcp.json should be updated');
      assert.equal(after.mcpServers.loreli.env.LORELI_AGENT, 'new-agent');

      // .cursor/mcp.json should also be updated
      const cursor = JSON.parse(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8'));
      assert.equal(cursor.mcpServers.loreli.env.LORELI_SESSION, 'new-session', '.cursor/mcp.json should be updated');
    });

    it('overwrites .mcp.json when context changes between sessions', async function contextUpdate() {
      const cwd = join(root, 'session-change');

      // First prepare: session A
      await prepare(cwd, { session: 'session-A', agent: 'agent-A', repo: 'o/r' });
      const first = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      assert.equal(first.mcpServers.loreli.env.LORELI_SESSION, 'session-A');

      // Second prepare: session B — should update to B
      await prepare(cwd, { session: 'session-B', agent: 'agent-B', repo: 'o/r' });
      const second = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      assert.equal(second.mcpServers.loreli.env.LORELI_SESSION, 'session-B', 'session should be updated');
      assert.equal(second.mcpServers.loreli.env.LORELI_AGENT, 'agent-B', 'agent should be updated');
    });

    it('writes env vars into .codex/config.toml when context is provided', async function contextCodexEnvVars() {
      const cwd = join(root, 'context-codex');
      await prepare(cwd, { session: 's1', agent: 'meg-0', repo: 'o/r' });

      const toml = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
      assert.ok(toml.includes('LORELI_SESSION = "s1"'), 'TOML should have LORELI_SESSION');
      assert.ok(toml.includes('LORELI_AGENT = "meg-0"'), 'TOML should have LORELI_AGENT');
      assert.ok(toml.includes('LORELI_REPO = "o/r"'), 'TOML should have LORELI_REPO');
    });

    it('propagates LORELI_HOME in .mcp.json env when context includes home', async function propagatesHome() {
      const cwd = join(root, 'home-prop');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', home: '/custom/loreli-home' });

      const parsed = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      const env = parsed.mcpServers?.loreli?.env;
      assert.equal(env.LORELI_HOME, '/custom/loreli-home', 'should propagate LORELI_HOME');
    });

    it('.mcp.json uses Claude Code interpolation ref for GITHUB_TOKEN, not literal value', async function claudeTokenRef() {
      const cwd = join(root, 'token-prop');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_test123' });

      const parsed = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      const env = parsed.mcpServers?.loreli?.env;
      assert.equal(env?.GITHUB_TOKEN, '${GITHUB_TOKEN}',
        '.mcp.json should have Claude Code interpolation reference');
      assert.ok(!JSON.stringify(parsed).includes('ghp_test123'),
        '.mcp.json must not contain the literal token value');
    });

    it('propagates LORELI_HOME in .codex/config.toml env when context includes home', async function propagatesHomeTOML() {
      const cwd = join(root, 'home-prop-toml');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', home: '/custom/home' });

      const toml = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
      assert.ok(toml.includes('LORELI_HOME = "/custom/home"'), 'TOML should include LORELI_HOME');
    });

    it('.codex/config.toml uses env_vars forwarding for GITHUB_TOKEN, not literal value', async function codexTokenForward() {
      const cwd = join(root, 'token-prop-toml');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_tok' });

      const toml = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
      assert.ok(toml.includes('env_vars = ["GITHUB_TOKEN"]'),
        'TOML should forward GITHUB_TOKEN via env_vars');
      assert.ok(!toml.includes('ghp_tok'),
        'TOML must not contain the literal token value');
    });

    it('writes static config when no context is provided (backward compat)', async function noContextBackwardCompat() {
      const cwd = join(root, 'no-context');
      await prepare(cwd);

      const parsed = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      assert.ok(parsed.mcpServers?.loreli, 'should still have loreli server');
      assert.equal(parsed.mcpServers.loreli.env, undefined, 'should not have env section without context');
    });
  });

  describe('deny scaffolding', function denySuite() {
    it('prepare scaffolds .loreli/deny.sh when deny list is non-empty', async function scaffoldsDenyScript() {
      const cwd = join(root, 'deny-scaffold');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const script = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(script.includes('#!/bin/bash'), 'should have shebang');
      assert.ok(script.includes('exit 2'), 'should exit 2 to block');
    });

    it('deny.sh contains case statement matching each denied command', async function caseStatement() {
      const cwd = join(root, 'deny-case');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl', 'wget'] });

      const script = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(script.includes('gh'), 'should match gh');
      assert.ok(script.includes('curl'), 'should match curl');
      assert.ok(script.includes('wget'), 'should match wget');
    });

    it('deny.sh is executable (mode 0o755)', async function denyExecutable() {
      const cwd = join(root, 'deny-exec');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const s = await stat(join(cwd, '.loreli', 'deny.sh'));
      // Check owner-execute bit is set
      assert.ok(s.mode & 0o100, 'should be executable by owner');
    });

    it('prepare scaffolds .claude/settings.local.json with PreToolUse hook', async function claudeHookScaffold() {
      const cwd = join(root, 'deny-claude');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const parsed = JSON.parse(await readFile(join(cwd, '.claude', 'settings.local.json'), 'utf8'));
      assert.ok(parsed.hooks, 'should have hooks');
      assert.ok(parsed.hooks.PreToolUse, 'should have PreToolUse hook');
      assert.ok(parsed.hooks.PreToolUse[0].matcher === 'Bash', 'should match Bash tools');
    });

    it('prepare scaffolds .cursor/hooks.json with beforeShellExecution hook', async function cursorHookScaffold() {
      const cwd = join(root, 'deny-cursor');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const parsed = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
      assert.ok(parsed.hooks, 'should have hooks');
      assert.ok(parsed.hooks.beforeShellExecution, 'should have beforeShellExecution hook');
      assert.ok(parsed.hooks.beforeShellExecution[0].matcher.includes('gh'), 'matcher should cover gh');
      assert.ok(parsed.hooks.beforeShellExecution[0].matcher.includes('curl'), 'matcher should cover curl');
    });

    it('cursor hooks.json matcher regex covers all denied commands', async function cursorMatcherRegex() {
      const cwd = join(root, 'deny-cursor-regex');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl', 'wget'] });

      const parsed = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
      const matcher = parsed.hooks.beforeShellExecution[0].matcher;
      // Should match commands starting with each denied command
      assert.ok(new RegExp(matcher).test('gh pr create'), 'should match gh commands');
      assert.ok(new RegExp(matcher).test('curl https://api.github.com'), 'should match curl commands');
      assert.ok(new RegExp(matcher).test('wget http://example.com'), 'should match wget commands');
      assert.ok(new RegExp(matcher).test('git push'), 'git should be routed through deny.sh for security checks');
    });

    it('prepare scaffolds deny.sh even when deny list is empty (unconditional security)', async function scaffoldsDenyWhenEmpty() {
      const cwd = join(root, 'deny-empty');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: [] });

      const script = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(script.includes('#!/bin/bash'), 'deny.sh should always be scaffolded');
    });

    it('prepare merges deny hook into existing .claude/settings.local.json', async function mergeClaudeHooks() {
      const cwd = join(root, 'merge-claude');
      await mkdir(join(cwd, '.claude'), { recursive: true });

      const existing = {
        hooks: {
          PreToolUse: [{
            matcher: 'Write',
            hooks: [{ type: 'command', command: 'bash ./my-linter.sh' }]
          }]
        }
      };
      await writeFile(join(cwd, '.claude', 'settings.local.json'), JSON.stringify(existing, null, 2));

      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const parsed = JSON.parse(await readFile(join(cwd, '.claude', 'settings.local.json'), 'utf8'));
      assert.equal(parsed.hooks.PreToolUse.length, 3, 'should have user hook + deny hook + protect hook');
      assert.equal(parsed.hooks.PreToolUse[0].matcher, 'Write', 'user hook should be preserved');
      const deny = parsed.hooks.PreToolUse.find(function isDeny(h) {
        return h.hooks?.[0]?.command?.includes('deny.sh');
      });
      assert.ok(deny, 'should have loreli deny hook');
      assert.equal(deny.matcher, 'Bash');
      const protect = parsed.hooks.PreToolUse.find(function isProtect(h) {
        return h.hooks?.[0]?.command?.includes('protect.sh');
      });
      assert.ok(protect, 'should have loreli protect hook');
      assert.equal(protect.matcher, 'Write|Edit|MultiEdit');
    });

    it('prepare merges deny hook into existing .cursor/hooks.json', async function mergeCursorHooks() {
      const cwd = join(root, 'merge-cursor');
      await mkdir(join(cwd, '.cursor'), { recursive: true });

      // Pre-create a hooks file with a custom user hook
      const existing = {
        version: 1,
        hooks: {
          beforeShellExecution: [{
            command: 'bash ./format-check.sh',
            matcher: '^prettier '
          }]
        }
      };
      await writeFile(join(cwd, '.cursor', 'hooks.json'), JSON.stringify(existing, null, 2));

      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const parsed = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
      assert.equal(parsed.version, 1, 'should preserve version');
      assert.equal(parsed.hooks.beforeShellExecution.length, 2, 'should have both user hook and deny hook');
      assert.equal(parsed.hooks.beforeShellExecution[0].matcher, '^prettier ', 'user hook preserved');
      const loreli = parsed.hooks.beforeShellExecution.find(function isDeny(h) {
        return h.command?.includes('deny.sh');
      });
      assert.ok(loreli, 'should have loreli deny hook');
    });

    it('prepare updates existing Loreli deny hook when deny list changes', async function updatesDenyHook() {
      const cwd = join(root, 'update-deny');

      // First prepare with gh only
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });
      const first = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
      assert.equal(first.hooks.beforeShellExecution.length, 1);
      assert.ok(first.hooks.beforeShellExecution[0].matcher.includes('gh'));
      assert.ok(!first.hooks.beforeShellExecution[0].matcher.includes('curl'));

      // Second prepare with gh + curl — should update, not duplicate
      await prepare(cwd, { session: 's2', agent: 'a2', repo: 'o/r', denied: ['gh', 'curl'] });
      const second = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
      assert.equal(second.hooks.beforeShellExecution.length, 1, 'should update in place, not duplicate');
      assert.ok(second.hooks.beforeShellExecution[0].matcher.includes('curl'), 'matcher should now include curl');
    });

    it('prepare preserves non-hook keys in .claude/settings.local.json', async function preservesNonHookKeys() {
      const cwd = join(root, 'preserve-keys');
      await mkdir(join(cwd, '.claude'), { recursive: true });

      // Pre-create with extra top-level keys
      const existing = {
        permissions: { allow: ['Read', 'Write'] },
        hooks: {
          PreToolUse: [{
            matcher: 'Write',
            hooks: [{ type: 'command', command: 'bash ./check.sh' }]
          }]
        }
      };
      await writeFile(join(cwd, '.claude', 'settings.local.json'), JSON.stringify(existing, null, 2));

      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const parsed = JSON.parse(await readFile(join(cwd, '.claude', 'settings.local.json'), 'utf8'));
      assert.deepEqual(parsed.permissions, { allow: ['Read', 'Write'] }, 'non-hook keys should survive merge');
      assert.equal(parsed.hooks.PreToolUse.length, 3, 'should have user + deny + protect hooks');
    });

    it('deny.sh is always overwritten when deny list changes', async function denyShOverwritten() {
      const cwd = join(root, 'deny-overwrite');

      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });
      const first = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(first.includes('gh'), 'first deny.sh should block gh');
      assert.ok(!first.includes('curl'), 'first deny.sh should not block curl');

      await prepare(cwd, { session: 's2', agent: 'a2', repo: 'o/r', denied: ['gh', 'curl'] });
      const second = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(second.includes('curl'), 'updated deny.sh should block curl');
    });

    describe('denyScript()', function denyScriptFn() {
      it('generates a bash script with case statement for denied commands', function generates() {
        const script = denyScript(['gh', 'curl']);
        assert.ok(script.includes('#!/bin/bash'));
        assert.ok(script.includes('gh|curl'));
        assert.ok(script.includes('exit 2'));
        assert.ok(script.includes('exit 0'));
      });

      it('whitelists loreli in the read-only commands', function loreliWhitelist() {
        const script = denyScript(['gh', 'curl']);
        assert.ok(script.includes('loreli'), 'loreli should be in the read-only whitelist');
      });
    });

    describe('claudeHooks()', function claudeHooksFn() {
      it('generates JSON with PreToolUse hook referencing deny.sh', function generates() {
        const json = claudeHooks();
        const parsed = JSON.parse(json);
        assert.ok(parsed.hooks.PreToolUse[0].hooks[0].command.includes('deny.sh'));
      });
    });

    describe('cursorHooks()', function cursorHooksFn() {
      it('generates JSON with beforeShellExecution hook and regex matcher', function generates() {
        const json = cursorHooks(['gh', 'curl']);
        const parsed = JSON.parse(json);
        assert.equal(parsed.version, 1);
        assert.ok(parsed.hooks.beforeShellExecution[0].matcher.includes('gh'));
      });
    });
  });

  describe('deny script integration', function denyIntegration() {
    it('deny.sh exits 2 for Claude-format input with denied command', async function claudeFormatDenied() {
      const { execSync } = await import('node:child_process');
      const cwd = join(root, 'deny-int-claude');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const input = JSON.stringify({ tool_input: { command: 'gh pr create --title "test"' } });
      try {
        execSync(`echo '${input}' | bash .loreli/deny.sh`, { cwd, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should exit 2 for denied command');
      }
    });

    it('deny.sh exits 0 for Claude-format input with allowed command', async function claudeFormatAllowed() {
      const { execSync } = await import('node:child_process');
      const cwd = join(root, 'deny-int-claude-ok');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const input = JSON.stringify({ tool_input: { command: 'git push origin main' } });
      const result = execSync(`echo '${input}' | bash .loreli/deny.sh`, { cwd, encoding: 'utf8' });
      // No error means exit 0
      assert.equal(typeof result, 'string');
    });

    it('deny.sh exits 2 for Cursor-format input with denied command', async function cursorFormatDenied() {
      const { execSync } = await import('node:child_process');
      const cwd = join(root, 'deny-int-cursor');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const input = JSON.stringify({ command: 'curl https://api.github.com/repos' });
      try {
        execSync(`echo '${input}' | bash .loreli/deny.sh`, { cwd, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should exit 2 for denied command');
      }
    });

    it('deny.sh exits 0 for Cursor-format input with allowed command', async function cursorFormatAllowed() {
      const { execSync } = await import('node:child_process');
      const cwd = join(root, 'deny-int-cursor-ok');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh', 'curl'] });

      const input = JSON.stringify({ command: 'npm test' });
      const result = execSync(`echo '${input}' | bash .loreli/deny.sh`, { cwd, encoding: 'utf8' });
      assert.equal(typeof result, 'string');
    });

    it('deny.sh blocks rm .gitignore as protected path modification', async function blocksRmGitignore() {
      const cwd = join(root, 'deny-prot-rm');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'rm .gitignore' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block rm on protected .gitignore');
      }
    });

    it('deny.sh blocks node command referencing .gitignore (scripting escape)', async function blocksNodeGitignore() {
      const cwd = join(root, 'deny-prot-node');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'node script.js .gitignore' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block scripting language access to protected paths');
      }
    });

    it('deny.sh allows cat .gitignore (read-only whitelist)', async function allowsCatGitignore() {
      const cwd = join(root, 'deny-prot-cat');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'cat .gitignore' } });
      execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
    });

    it('deny.sh allows git diff on protected path (git read command)', async function allowsGitDiffProtected() {
      const cwd = join(root, 'deny-prot-gitdiff');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'git diff .cursor/mcp.json' } });
      execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
    });

    it('deny.sh allows git status (no protected path reference)', async function allowsGitStatus() {
      const cwd = join(root, 'deny-prot-status');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'git status' } });
      execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
    });

    it('deny.sh blocks git commit --no-verify', async function blocksNoVerify() {
      const cwd = join(root, 'deny-noverify');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'git commit --no-verify -m "bypass"' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block --no-verify on commit');
      }
    });

    it('deny.sh blocks /usr/bin/git commit --no-verify (full path evasion)', async function blocksFullPathNoVerify() {
      const cwd = join(root, 'deny-fullpath');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: '/usr/bin/git commit --no-verify' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block --no-verify via full path');
      }
    });

    it('deny.sh blocks command git commit -n (command prefix evasion)', async function blocksCommandPrefixN() {
      const cwd = join(root, 'deny-cmdprefix');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'command git commit -n -m "bypass"' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block -n via command prefix');
      }
    });

    it('deny.sh blocks git merge --no-verify (commit-family)', async function blocksMergeNoVerify() {
      const cwd = join(root, 'deny-merge-nv');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { command: 'git merge --no-verify feature' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block --no-verify on merge');
      }
    });

    it('deny.sh blocks git commit when scaffolding files are staged', async function blocksScaffoldingStaged() {
      const cwd = join(root, 'deny-scaffold-staged');
      execFileSync('git', ['init', cwd]);
      execFileSync('git', ['-C', cwd, 'commit', '--allow-empty', '-m', 'initial']);
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      execFileSync('git', ['-C', cwd, 'add', '-f', '.mcp.json']);

      const input = JSON.stringify({ tool_input: { command: 'git commit -m "test"' } });
      try {
        execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block commit when scaffolding files are staged');
      }
    });

    it('deny.sh allows git commit for clean staged files', async function allowsCleanCommit() {
      const cwd = join(root, 'deny-clean-commit');
      execFileSync('git', ['init', cwd]);
      execFileSync('git', ['-C', cwd, 'commit', '--allow-empty', '-m', 'initial']);
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      await writeFile(join(cwd, 'solution.js'), 'console.log("hello");\n');
      execFileSync('git', ['-C', cwd, 'add', 'solution.js']);

      const input = JSON.stringify({ tool_input: { command: 'git commit -m "feat: solution"' } });
      execFileSync('bash', ['.loreli/deny.sh'], { cwd, input, encoding: 'utf8' });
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

    it('uses ~/.loreli/workspaces as default root', function defaultRoot() {
      const p = pathFor('test-agent');
      assert.ok(p.includes('.loreli'), `should be under .loreli: ${p}`);
      assert.ok(p.includes('workspaces'), `should be under workspaces: ${p}`);
    });

    it('pathFor() throws on unsafe names', function pathForThrows() {
      assert.throws(() => pathFor('../etc'), /Invalid agent name/);
      assert.throws(() => pathFor('foo bar'), /Invalid agent name/);
      assert.throws(() => pathFor('foo/bar'), /Invalid agent name/);
      assert.throws(() => pathFor(''), /Invalid agent name/);
    });

    it('pathFor() accepts safe names', function pathForSafe() {
      const result = pathFor('optimus-0');
      assert.ok(result.endsWith('loreli-optimus-0'));
    });
  });

  describe('#mirror', function mirrorSuite() {
    it('creates a bare clone from a local repo URL', async function bareClone() {
      // Set up a local "remote" repo to mirror from
      const remote = join(root, 'remote.git');
      execFileSync('git', ['init', '--bare', remote]);
      const workdir = join(root, 'init-mirror');
      execFileSync('git', ['clone', remote, workdir]);
      execFileSync('git', ['-C', workdir, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', workdir, 'push', 'origin', 'main']);

      const bare = await mirror(`file://${remote}`, { home: root });
      const s = await stat(bare);
      assert.ok(s.isDirectory(), 'bare mirror should exist');

      // Verify it's a bare repo
      const isBare = execFileSync('git', ['-C', bare, 'rev-parse', '--is-bare-repository'],
        { encoding: 'utf8' }).trim();
      assert.equal(isBare, 'true', 'mirror should be a bare repo');
    });

    it('is idempotent — second call fetches instead of re-cloning', async function mirrorIdempotent() {
      const remote = join(root, 'remote-idem.git');
      execFileSync('git', ['init', '--bare', remote]);
      const workdir = join(root, 'init-idem');
      execFileSync('git', ['clone', remote, workdir]);
      execFileSync('git', ['-C', workdir, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', workdir, 'push', 'origin', 'main']);

      const first = await mirror(`file://${remote}`, { home: root });
      const second = await mirror(`file://${remote}`, { home: root });
      assert.equal(first, second, 'should return the same path on second call');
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

    it('passes context to prepare so MCP configs have agent env vars', async function contextInWorktree() {
      const ctx = { session: 's1', agent: 'wt-agent-0', repo: 'o/r' };
      const cwd = await create(bareRepo, 'main', 'wt-agent-0', root, ctx);

      const parsed = JSON.parse(await readFile(join(cwd, '.mcp.json'), 'utf8'));
      const env = parsed.mcpServers?.loreli?.env;
      assert.ok(env, 'worktree .mcp.json should have env section');
      assert.equal(env.LORELI_SESSION, 's1');
      assert.equal(env.LORELI_AGENT, 'wt-agent-0');
    });

    it('creates worktree on a named branch, not detached HEAD', async function namedBranch() {
      const cwd = await create(bareRepo, 'main', 'branch-agent', root);

      // The agent needs a real branch to commit/push.
      // Detached HEAD (`--detach`) leaves `git status` showing
      // "HEAD (no branch)" which prevents normal git workflows.
      const branch = execFileSync(
        'git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'],
        { encoding: 'utf8' }
      ).trim();

      assert.notEqual(branch, 'HEAD',
        'worktree should be on a named branch, not detached HEAD');
      assert.ok(branch.includes('branch-agent'),
        `branch name should include agent name (got: ${branch})`);
    });

    it('configures push URL with token when context includes token', async function pushUrl() {
      const ctx = { session: 's1', agent: 'push-agent', repo: 'o/r', token: 'ghp_test_token_123' };
      const cwd = await create(bareRepo, 'main', 'push-agent', root, ctx);

      // The agent needs to push to GitHub, not just the local bare mirror.
      // Without an authenticated push URL, git push goes to the local
      // bare repo and the branch never appears on GitHub.
      const pushUrl = execFileSync(
        'git', ['-C', cwd, 'remote', 'get-url', '--push', 'origin'],
        { encoding: 'utf8' }
      ).trim();

      assert.ok(pushUrl.includes('github.com'),
        `push URL should point to GitHub (got: ${pushUrl})`);
      assert.ok(pushUrl.includes('ghp_test_token_123'),
        'push URL should include the auth token');
    });

    it('configures git credential helper when context has token', async function credentialHelper() {
      const ctx = { session: 's1', agent: 'cred-agent', repo: 'o/r', token: 'ghp_cred_test' };
      const cwd = await create(bareRepo, 'main', 'cred-agent', root, ctx);

      // Defense-in-depth: if an agent creates an alternate git directory
      // (e.g. /tmp/git-dir) without our pre-configured push URL, git push
      // still needs to authenticate. A credential helper that reads
      // GITHUB_TOKEN from the environment ensures push works from any
      // git directory, as long as the env var is set.
      const helper = execFileSync(
        'git', ['-C', cwd, 'config', 'credential.helper'],
        { encoding: 'utf8' }
      ).trim();

      assert.ok(helper.length > 0, 'credential helper should be configured');

      // The helper script should exist and be executable
      assert.ok(helper.includes('git-credential'),
        `credential helper should reference a git-credential script (got: ${helper})`);
    });

    it('writes .git/loreli.env with GITHUB_TOKEN when context has token', async function gitEnvFile() {
      const ctx = { session: 's1', agent: 'env-agent', repo: 'o/r', token: 'ghp_env_file_token' };
      const cwd = await create(bareRepo, 'main', 'env-agent', root, ctx);

      const content = await readFile(join(cwd, '.git', 'loreli.env'), 'utf8');
      assert.equal(content, 'GITHUB_TOKEN=ghp_env_file_token\n',
        '.git/loreli.env should contain the token in dotenv format');
    });

    it('.git/loreli.env is mode 0o600 (owner read/write only)', async function gitEnvFileMode() {
      const ctx = { session: 's1', agent: 'mode-agent', repo: 'o/r', token: 'ghp_mode_tok' };
      const cwd = await create(bareRepo, 'main', 'mode-agent', root, ctx);

      const s = await stat(join(cwd, '.git', 'loreli.env'));
      assert.equal(s.mode & 0o777, 0o600, '.git/loreli.env should be 0600');
    });

    it('.git is a directory so all state is workspace-local', async function gitDir() {
      const cwd = await create(bareRepo, 'main', 'sandbox-agent', root);

      const gitPath = join(cwd, '.git');
      const s = await stat(gitPath);

      // Sandboxed agents (Codex) can only write to their workspace directory.
      // Git worktrees store metadata (refs, HEAD, index) in the parent bare
      // repo directory, which is outside the sandbox. A clone puts .git/
      // inside the workspace, making all git operations sandbox-compatible.
      assert.ok(s.isDirectory(),
        '.git should be a directory (clone), not a file (worktree)');
    });

    it('agent can commit without writing outside workspace', async function commitLocal() {
      const cwd = await create(bareRepo, 'main', 'commit-agent', root);

      // Write a file, stage, and commit entirely within the workspace.
      // If .git is a worktree file pointing outside the workspace,
      // this commit would require writing to the external bare repo's
      // refs — which fails in sandboxed environments.
      await writeFile(join(cwd, 'test.txt'), 'hello');
      execFileSync('git', ['-C', cwd, 'add', 'test.txt']);
      execFileSync('git', ['-C', cwd, 'commit', '-m', 'test commit']);

      const log = execFileSync(
        'git', ['-C', cwd, 'log', '--oneline', '-1'],
        { encoding: 'utf8' }
      ).trim();
      assert.ok(log.includes('test commit'),
        'commit should succeed with all state in the workspace');
    });

    it('hasChanges returns true when workspace has untracked or modified files', async function detectChanges() {
      const { hasChanges } = await import('../src/index.js');
      const cwd = await create(bareRepo, 'main', 'changes-agent', root);

      // Fresh workspace has scaffolding changes from prepare()
      // (.mcp.json, .codex/, .cursor/ etc.)
      const scaffolded = await hasChanges(cwd);
      assert.equal(scaffolded, true, 'workspace with scaffolding should report changes');

      // After commit, no changes expected
      execFileSync('git', ['-C', cwd, 'add', '-A']);
      execFileSync('git', ['-C', cwd, 'commit', '-m', 'scaffolding']);
      const after = await hasChanges(cwd);
      assert.equal(after, false, 'workspace after commit should have no changes');
    });

    it('commitAndPush excludes config files even when previously tracked in main', async function excludesConfigs() {
      // Simulate a real scenario: a previous E2E run merged a PR that
      // committed .mcp.json and .codex/ to main. When we clone main,
      // these files are ALREADY TRACKED, and .gitignore does not prevent
      // modifications to tracked files from being staged by `git add -A`.
      const setup = join(root, 'seed-workdir');
      execFileSync('git', ['clone', bareRepo, setup]);
      await mkdir(join(setup, '.codex'), { recursive: true });
      await writeFile(join(setup, '.mcp.json'), '{"old": true}\n');
      await writeFile(join(setup, '.codex', 'config.toml'), '[old]\n');
      await mkdir(join(setup, '.cursor'), { recursive: true });
      await writeFile(join(setup, '.cursor', 'mcp.json'), '{"old": true}\n');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'previous run leaked configs']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Now create a fresh workspace (clones main with tracked configs)
      const ctx = { session: 'test-session', agent: 'ignore-agent', repo: 'owner/repo', token: 'ghp_test_token_1234567890' };
      const cwd = await create(bareRepo, 'main', 'ignore-agent', root, ctx);

      // Create agent work files (should be committed)
      await mkdir(join(cwd, 'code-golf'), { recursive: true });
      await writeFile(join(cwd, 'code-golf', 'solution.js'), 'module.exports=n=>n.toString(16);\n');

      const { commitAndPush } = await import('../src/index.js');
      await commitAndPush(cwd, 'feat: add solution');

      // Config files must be COMPLETELY ABSENT from the diff — not added,
      // not modified, not deleted. Any trace of scaffolding in the PR diff
      // confuses reviewer agents who flag them as "scope violations."
      // Only agent-authored work should appear.
      const all = execFileSync(
        'git', ['-C', cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'],
        { encoding: 'utf8' }
      ).trim().split('\n');

      assert.ok(all.includes('code-golf/solution.js'),
        `agent work should be committed (got: ${all})`);

      assert.ok(!all.includes('.mcp.json'),
        `.mcp.json must NOT appear in diff at all (got: ${all})`);
      assert.ok(!all.some(f => f.startsWith('.codex/')),
        `.codex/ must NOT appear in diff at all (got: ${all})`);
      assert.ok(!all.some(f => f.startsWith('.cursor/')),
        `.cursor/ must NOT appear in diff at all (got: ${all})`);
      assert.ok(!all.includes('.secretlintrc.json'),
        `.secretlintrc.json must NOT appear in diff at all (got: ${all})`);
    });

    it('commitAndPush excludes .secretlintrc.json even when tracked in main', async function excludesSecretlintrc() {
      const setup = join(root, 'seed-secretlintrc');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, '.secretlintrc.json'), '{"rules":[]}\n');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'previous run leaked secretlintrc']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const ctx = { session: 'test-session', agent: 'lint-agent', repo: 'owner/repo' };
      const cwd = await create(bareRepo, 'main', 'lint-agent', root, ctx);

      await mkdir(join(cwd, 'code-golf'), { recursive: true });
      await writeFile(join(cwd, 'code-golf', 'solution.js'), 'module.exports=n=>n+1;\n');

      const { commitAndPush } = await import('../src/index.js');
      await commitAndPush(cwd, 'feat: add solution');

      const all = execFileSync(
        'git', ['-C', cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'],
        { encoding: 'utf8' }
      ).trim().split('\n');

      assert.ok(all.includes('code-golf/solution.js'),
        `agent work should be committed (got: ${all})`);
      assert.ok(!all.includes('.secretlintrc.json'),
        `.secretlintrc.json must NOT appear in commit (got: ${all})`);
    });

    it('reset succeeds when ignored scaffolding files conflict with tracked versions on main', async function resetWithConflict() {
      // Reproduce the real E2E scenario:
      // 1. Workspace created from clean main (no .secretlintrc.json)
      // 2. prepare() writes .secretlintrc.json (untracked, in .gitignore)
      // 3. Another agent's merged PR adds .secretlintrc.json to main
      // 4. reset() fetches origin and switches branches — must not fail
      const bareConflict = join(root, 'reset-conflict-bare.git');
      execFileSync('git', ['init', '--bare', bareConflict]);
      const seedConflict = join(root, 'reset-conflict-seed');
      execFileSync('git', ['clone', bareConflict, seedConflict]);
      await writeFile(join(seedConflict, 'README.md'), '# test\n');
      execFileSync('git', ['-C', seedConflict, 'add', '-A']);
      execFileSync('git', ['-C', seedConflict, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', seedConflict, 'push', 'origin', 'main']);

      const ctx = { session: 'test-session', agent: 'reset-agent', repo: 'owner/repo' };
      const cwd = await create(bareConflict, 'main', 'reset-agent', root, ctx);

      // Simulate another agent merging .secretlintrc.json to main
      const pusher = join(root, 'reset-conflict-pusher');
      execFileSync('git', ['clone', bareConflict, pusher]);
      await writeFile(join(pusher, '.secretlintrc.json'), '{"rules":[]}\n');
      execFileSync('git', ['-C', pusher, 'add', '-A']);
      execFileSync('git', ['-C', pusher, 'commit', '-m', 'other agent leaked secretlintrc']);
      execFileSync('git', ['-C', pusher, 'push', 'origin', 'main']);

      // Local .secretlintrc.json is untracked+ignored (from prepare),
      // origin/main now has it tracked. reset() must not fail.
      await assert.doesNotReject(
        reset(cwd, 'reset-agent'),
        'reset must succeed even when ignored scaffolding conflicts with tracked files on main'
      );
    });

    it('scaffolding files are invisible to direct git add -A when tracked in main', async function skipWorktree() {
      // When agents (like Codex) run `git add -A && git commit` directly
      // instead of using commitAndPush(), scaffolding files must still be
      // excluded. This requires git skip-worktree flags set during scaffold.
      const setup = join(root, 'skipwt-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await mkdir(join(setup, '.codex'), { recursive: true });
      await writeFile(join(setup, '.mcp.json'), '{"old": true}\n');
      await writeFile(join(setup, '.codex', 'config.toml'), '[old]\n');
      await mkdir(join(setup, '.cursor'), { recursive: true });
      await writeFile(join(setup, '.cursor', 'mcp.json'), '{"old": true}\n');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'configs on main']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const ctx = { session: 'test', agent: 'skipwt-agent', repo: 'o/r', token: 'ghp_test' };
      const cwd = await create(bareRepo, 'main', 'skipwt-agent', root, ctx);

      // Simulate agent doing direct git operations (like Codex does)
      await mkdir(join(cwd, 'code-golf'), { recursive: true });
      await writeFile(join(cwd, 'code-golf', 'solution.js'), 'console.log("hello");\n');
      execFileSync('git', ['-C', cwd, 'add', '-A']);
      execFileSync('git', ['-C', cwd, 'commit', '-m', 'agent work']);

      const files = execFileSync(
        'git', ['-C', cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'],
        { encoding: 'utf8' }
      ).trim().split('\n');

      assert.ok(files.includes('code-golf/solution.js'),
        `agent work should be committed (got: ${files})`);
      assert.ok(!files.includes('.mcp.json'),
        `.mcp.json must NOT appear in direct git commit (got: ${files})`);
      assert.ok(!files.some(function isCodex(f) { return f.startsWith('.codex/'); }),
        `.codex/ must NOT appear in direct git commit (got: ${files})`);
      assert.ok(!files.some(function isCursor(f) { return f.startsWith('.cursor/'); }),
        `.cursor/ must NOT appear in direct git commit (got: ${files})`);
    });

    it('commitAndPush excludes .loreli-prompt-* and .loreli-task-* even when tracked in main', async function excludesPromptFiles() {
      // A previous E2E run may have leaked prompt/task files into main.
      // Once tracked, .gitignore cannot prevent `git add -A` from staging
      // modifications. commitAndPush must explicitly unstage them via
      // `git reset HEAD`, just like it does for .mcp.json and .codex/.
      const setup = join(root, 'seed-prompt-workdir');
      execFileSync('git', ['clone', bareRepo, setup]);
      // Simulate previous run leaking prompt/task files into main
      await writeFile(join(setup, '.loreli-prompt-plan.md'), '# Old Plan\n');
      await writeFile(join(setup, '.loreli-task-old.md'), '# Old Task\n');
      await writeFile(join(setup, 'README.md'), 'base');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'previous run leaked prompt files']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const ctx = { session: 'test-session', agent: 'prompt-agent', repo: 'owner/repo', token: 'ghp_test_token_prompt' };
      const cwd = await create(bareRepo, 'main', 'prompt-agent', root, ctx);

      // Loreli overwrites prompt files with new content for the current run
      await writeFile(join(cwd, '.loreli-prompt-plan.md'), '# New Plan\nImplement code golf');
      await writeFile(join(cwd, '.loreli-task-old.md'), '# New Task\nSolve the challenge');

      // Simulate agent work (should be committed)
      await mkdir(join(cwd, 'code-golf'), { recursive: true });
      await writeFile(join(cwd, 'code-golf', 'solution.js'), 'module.exports=n=>n+1;\n');

      const { commitAndPush } = await import('../src/index.js');
      await commitAndPush(cwd, 'feat: add solution');

      const files = execFileSync(
        'git', ['-C', cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'],
        { encoding: 'utf8' }
      ).trim().split('\n');

      assert.ok(files.includes('code-golf/solution.js'),
        `agent work should be committed (got: ${files})`);
      assert.ok(!files.some(function isPrompt(f) { return f.startsWith('.loreli-prompt-'); }),
        `.loreli-prompt-* must NOT appear in diff (got: ${files})`);
      assert.ok(!files.some(function isTask(f) { return f.startsWith('.loreli-task-'); }),
        `.loreli-task-* must NOT appear in diff (got: ${files})`);
    });

    it('commitAndPush stages, commits, and pushes workspace changes', async function commitPush() {
      // No context — remote stays pointed at local bare repo so push works
      const cwd = await create(bareRepo, 'main', 'push-agent', root);

      // Create a new file (simulates agent creating code)
      await writeFile(join(cwd, 'solution.js'), 'console.log("hello");\n');

      // commitAndPush should stage, commit, and push in one call.
      // This replaces the need for agents to run shell git commands,
      // which fails when macOS xattr flags confuse the model.
      const { commitAndPush } = await import('../src/index.js');
      const result = await commitAndPush(cwd, 'feat: implement solution');

      assert.ok(result.pushed, 'should report successful push');
      assert.ok(result.sha, 'should return the commit SHA');
      assert.equal(result.sha.length, 40, 'SHA should be 40 hex chars');

      // Verify the commit exists in git log
      const log = execFileSync(
        'git', ['-C', cwd, 'log', '--oneline', '-1'],
        { encoding: 'utf8' }
      ).trim();
      assert.ok(log.includes('implement solution'),
        `commit should be in log (got: ${log})`);
    });

    it('re-creates workspace when session ID changes between runs', async function sessionStaleness() {
      const ctx1 = { session: 'session-run-1', agent: 'stale-session-agent', repo: 'o/r' };
      const cwd1 = await create(bareRepo, 'main', 'stale-session-agent', root, ctx1);

      // Simulate agent work in the first session
      await writeFile(join(cwd1, 'old-work.txt'), 'from previous run');
      execFileSync('git', ['-C', cwd1, 'add', '-A']);
      execFileSync('git', ['-C', cwd1, 'commit', '-m', 'old session work']);

      // Verify the session marker was written
      const marker1 = await readFile(join(cwd1, '.loreli', 'session'), 'utf8');
      assert.equal(marker1, 'session-run-1');

      // Create again with a DIFFERENT session — should destroy and re-clone
      const ctx2 = { session: 'session-run-2', agent: 'stale-session-agent', repo: 'o/r' };
      const cwd2 = await create(bareRepo, 'main', 'stale-session-agent', root, ctx2);

      assert.equal(cwd1, cwd2, 'path should be the same');

      // Old work file should be gone — workspace was re-cloned
      await assert.rejects(
        stat(join(cwd2, 'old-work.txt')),
        { code: 'ENOENT' },
        'stale work file from previous session should be cleaned out'
      );

      // New session marker should be written
      const marker2 = await readFile(join(cwd2, '.loreli', 'session'), 'utf8');
      assert.equal(marker2, 'session-run-2');
    });

    it('reuses workspace when session ID matches current run', async function sessionReuse() {
      const ctx = { session: 'same-session', agent: 'reuse-agent', repo: 'o/r' };
      const cwd = await create(bareRepo, 'main', 'reuse-agent', root, ctx);

      // Simulate agent work
      await writeFile(join(cwd, 'work.txt'), 'in-progress');
      execFileSync('git', ['-C', cwd, 'add', '-A']);
      execFileSync('git', ['-C', cwd, 'commit', '-m', 'wip']);

      // Re-create with SAME session — should reuse
      const cwd2 = await create(bareRepo, 'main', 'reuse-agent', root, ctx);
      assert.equal(cwd, cwd2);

      // Work file should still be there
      const content = await readFile(join(cwd2, 'work.txt'), 'utf8');
      assert.equal(content, 'in-progress', 'workspace should be preserved within same session');
    });

    it('succeeds when a stale directory exists that is not a worktree of this repo', async function staleDirectory() {
      const target = pathFor('stale-agent', root);

      // Create a plain directory at the worktree target path.
      // This simulates a stale workspace left by a different bare repo
      // or a previous session that was interrupted mid-cleanup.
      // git worktree remove --force will fail because this directory
      // is not registered as a worktree of bareRepo.
      await mkdir(target, { recursive: true });
      await writeFile(join(target, 'leftover.txt'), 'stale');
      assert.ok((await stat(target)).isDirectory());

      // create() should succeed despite the stale directory existing.
      // Without rm before worktree add, git refuses to create into
      // an existing path regardless of worktree registry state.
      const cwd = await create(bareRepo, 'main', 'stale-agent', root);
      assert.ok((await stat(cwd)).isDirectory(), 'should create worktree despite stale directory');
      assert.equal(cwd, target, 'should use the same path');

      // The leftover file should be gone — worktree replaces the dir
      await assert.rejects(
        stat(join(cwd, 'leftover.txt')),
        { code: 'ENOENT' },
        'stale content should be cleaned out'
      );
    });
  });

  describe('#reset', function resetSuite() {
    it('resets workspace branch to origin/main for a fresh start', async function resetsBranch() {
      // Set up a bare remote with an initial commit
      const bareRepo = join(root, 'reset-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'reset-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'initial');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Create workspace (clones from bare, creates agent-0/work branch)
      const cwd = await create(bareRepo, 'main', 'agent-0', root);

      // Simulate agent work: create a file and commit
      await writeFile(join(cwd, 'work.txt'), 'agent output');
      execFileSync('git', ['-C', cwd, 'add', '-A']);
      execFileSync('git', ['-C', cwd, 'commit', '-m', 'agent work']);
      execFileSync('git', ['-C', cwd, 'push', '-u', 'origin', 'agent-0/work']);

      // Verify work.txt exists before reset
      const before = await readFile(join(cwd, 'work.txt'), 'utf8');
      assert.equal(before, 'agent output');

      // Reset workspace for next issue
      await reset(cwd, 'agent-0');

      // work.txt should be gone — branch is back to origin/main
      await assert.rejects(stat(join(cwd, 'work.txt')), { code: 'ENOENT' },
        'reset should remove agent work files');

      // README.md from main should still exist
      const readme = await readFile(join(cwd, 'README.md'), 'utf8');
      assert.equal(readme, 'initial');

      // Branch name should still be agent-0/work
      const branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current']).toString().trim();
      assert.equal(branch, 'agent-0/work');
    });

    it('creates per-issue branch when issue number is provided', async function perIssueBranch() {
      const bareRepo = join(root, 'issue-branch-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'issue-branch-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'initial');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const cwd = await create(bareRepo, 'main', 'agent-0', root);

      // Reset with issue number should create per-issue branch
      await reset(cwd, 'agent-0', 42);

      const branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current']).toString().trim();
      assert.equal(branch, 'agent-0/issue-42',
        'reset with issue number should create agent-0/issue-N branch');
    });

    it('updates local main to match origin/main after reset', async function localMainFresh() {
      const bareRepo = join(root, 'main-fresh-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'main-fresh-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'initial');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Create workspace — local main tracks origin/main at "initial"
      const cwd = await create(bareRepo, 'main', 'agent-0', root);

      // Simulate external PR merge: push a new commit to main via setup
      await writeFile(join(setup, 'code-golf.js'), 'solution');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'merge PR']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Reset workspace — should fetch the new commit AND update local main
      await reset(cwd, 'agent-0', 99);

      // The local main branch must point to the same commit as origin/main.
      // If it doesn't, `git diff main...branch` will show stale results
      // and reviewer agents will see incorrect diffs (Bug 21).
      const localMain = execFileSync('git', ['-C', cwd, 'rev-parse', 'main']).toString().trim();
      const originMain = execFileSync('git', ['-C', cwd, 'rev-parse', 'origin/main']).toString().trim();
      assert.equal(localMain, originMain,
        'local main must match origin/main after reset — stale main causes reviewer diff errors');
    });

    it('falls back to name/work branch when no issue number provided', async function fallbackBranch() {
      const bareRepo = join(root, 'fallback-branch-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'fallback-branch-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'initial');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const cwd = await create(bareRepo, 'main', 'agent-0', root);

      // Reset without issue number should use fallback branch
      await reset(cwd, 'agent-0');

      const branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current']).toString().trim();
      assert.equal(branch, 'agent-0/work',
        'reset without issue number should fall back to agent-0/work');
    });

    it('resets onto a custom base branch when base parameter is provided', async function customBaseBranch() {
      const bareRepo = join(root, 'custom-base-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'custom-base-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'main content');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial on main']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Create a loreli branch with different content
      execFileSync('git', ['-C', setup, 'checkout', '-b', 'loreli']);
      await writeFile(join(setup, 'base.txt'), 'loreli base');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'loreli base commit']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'loreli']);

      const cwd = await create(bareRepo, 'main', 'agent-0', root);

      await reset(cwd, 'agent-0', 7, 'loreli');

      const branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current']).toString().trim();
      assert.equal(branch, 'agent-0/issue-7',
        'should create per-issue branch');

      // base.txt from the loreli branch should be present
      const content = await readFile(join(cwd, 'base.txt'), 'utf8');
      assert.equal(content, 'loreli base',
        'workspace should be based on the loreli branch, not main');

      // Local loreli branch should track origin/loreli
      const localBase = execFileSync('git', ['-C', cwd, 'rev-parse', 'loreli']).toString().trim();
      const originBase = execFileSync('git', ['-C', cwd, 'rev-parse', 'origin/loreli']).toString().trim();
      assert.equal(localBase, originBase,
        'local loreli must match origin/loreli after reset');
    });

    it('defaults to main when base parameter is omitted', async function defaultsToMain() {
      const bareRepo = join(root, 'default-base-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'default-base-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'main content');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const cwd = await create(bareRepo, 'main', 'agent-0', root);

      // Omit the base parameter — should default to 'main'
      await reset(cwd, 'agent-0', 1);

      const readme = await readFile(join(cwd, 'README.md'), 'utf8');
      assert.equal(readme, 'main content',
        'workspace should be based on main when base is omitted');
    });

    it('re-scaffolds MCP configs after reset so CLI context commands stay available', async function resetRescaffoldsMcp() {
      const bareRepo = join(root, 'reset-rescaffold-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'reset-rescaffold-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'main content');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const context = {
        session: 'session-reset',
        agent: 'agent-0',
        repo: 'owner/repo',
        home: join(root, 'home')
      };
      const descriptors = lifecycleDescriptors();
      const cwd = await create(bareRepo, 'main', 'agent-0', root, context, descriptors);

      // Why this test exists:
      // reset() intentionally calls cleanScaffolding() to avoid branch checkout
      // conflicts from ignored files. A past regression stopped here, which
      // removed `.mcp.json`/`.codex`/`.cursor` and broke generic CLI skills
      // that execute `loreli tools context ...`.
      //
      // What this validates:
      // reset() must re-prepare workspace scaffolding after branch checkout so
      // MCP CLI entrypoints remain available for agents.
      await reset(cwd, 'agent-0', 12, 'main', { context, descriptors });

      await assert.doesNotReject(readFile(join(cwd, '.mcp.json'), 'utf8'),
        '.mcp.json must be restored after reset');
      await assert.doesNotReject(readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8'),
        '.cursor/mcp.json must be restored after reset');
      await assert.doesNotReject(readFile(join(cwd, '.codex', 'config.toml'), 'utf8'),
        '.codex/config.toml must be restored after reset');
    });
  });

  describe('#checkout', function checkoutSuite() {
    it('checks out a PR branch in a single-branch clone', async function checkoutPrBranch() {
      // Set up bare remote with initial commit
      const bareRepo = join(root, 'checkout-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'checkout-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'main content');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Simulate an action agent pushing a PR branch
      execFileSync('git', ['-C', setup, 'checkout', '-b', 'ravage-0/issue-42']);
      await writeFile(join(setup, 'solution.js'), 'module.exports = 42;\n');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'feat: solution']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'ravage-0/issue-42']);

      // Create reviewer workspace via create() — clones with --single-branch
      const cwd = await create(bareRepo, 'main', 'reviewer-0', root);

      // Verify the PR branch is NOT in the single-branch clone initially
      const remoteBranches = execFileSync(
        'git', ['-C', cwd, 'branch', '-r'],
        { encoding: 'utf8' }
      ).trim();
      assert.ok(!remoteBranches.includes('ravage-0/issue-42'),
        'single-branch clone should not have the PR branch initially');

      // checkout() should fetch and switch to the PR branch
      await checkout(cwd, 'ravage-0/issue-42');

      // Verify the workspace is on the PR branch with its files
      const branch = execFileSync(
        'git', ['-C', cwd, 'branch', '--show-current'],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(branch, 'ravage-0/issue-42');

      const solution = await readFile(join(cwd, 'solution.js'), 'utf8');
      assert.equal(solution, 'module.exports = 42;\n',
        'PR branch files should be present after checkout');
    });

    it('updates local main to match origin/main', async function checkoutUpdatesMain() {
      const bareRepo = join(root, 'checkout-main-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'checkout-main-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'v1');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Push a PR branch
      execFileSync('git', ['-C', setup, 'checkout', '-b', 'agent/issue-1']);
      await writeFile(join(setup, 'work.js'), 'done');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'agent work']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'agent/issue-1']);

      // Push a new commit to main (simulates a merged PR)
      execFileSync('git', ['-C', setup, 'checkout', 'main']);
      await writeFile(join(setup, 'README.md'), 'v2');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'merge']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const cwd = await create(bareRepo, 'main', 'rev-0', root);
      await checkout(cwd, 'agent/issue-1');

      const localMain = execFileSync(
        'git', ['-C', cwd, 'rev-parse', 'main'],
        { encoding: 'utf8' }
      ).trim();
      const originMain = execFileSync(
        'git', ['-C', cwd, 'rev-parse', 'origin/main'],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(localMain, originMain,
        'local main should match origin/main after checkout');
    });

    it('discards local changes before switching branches', async function checkoutDiscardsChanges() {
      const bareRepo = join(root, 'checkout-discard-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'checkout-discard-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'original');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Push PR branch
      execFileSync('git', ['-C', setup, 'checkout', '-b', 'pr-branch']);
      await writeFile(join(setup, 'feature.js'), 'new feature');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'feature']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'pr-branch']);

      const cwd = await create(bareRepo, 'main', 'dirty-agent', root);

      // Dirty the workspace
      await writeFile(join(cwd, 'README.md'), 'modified');
      await writeFile(join(cwd, 'untracked.txt'), 'junk');

      // checkout should succeed despite dirty workspace
      await checkout(cwd, 'pr-branch');

      const branch = execFileSync(
        'git', ['-C', cwd, 'branch', '--show-current'],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(branch, 'pr-branch');
    });

    it('syncs a custom base branch instead of main', async function checkoutCustomBase() {
      const bareRepo = join(root, 'checkout-custom-base-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'checkout-custom-base-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'v1');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      // Create loreli branch with diverging content
      execFileSync('git', ['-C', setup, 'checkout', '-b', 'loreli']);
      await writeFile(join(setup, 'base-marker.txt'), 'loreli');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'loreli base']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'loreli']);

      // Push a PR branch off loreli
      execFileSync('git', ['-C', setup, 'checkout', '-b', 'agent/issue-5']);
      await writeFile(join(setup, 'work.js'), 'done');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'agent work']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'agent/issue-5']);

      // Update loreli after workspace creation (simulates merged PR)
      execFileSync('git', ['-C', setup, 'checkout', 'loreli']);
      await writeFile(join(setup, 'README.md'), 'v2');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'merge']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'loreli']);

      const cwd = await create(bareRepo, 'main', 'rev-0', root);
      await checkout(cwd, 'agent/issue-5', 'loreli');

      // Local loreli branch should match origin/loreli
      const localBase = execFileSync(
        'git', ['-C', cwd, 'rev-parse', 'loreli'],
        { encoding: 'utf8' }
      ).trim();
      const originBase = execFileSync(
        'git', ['-C', cwd, 'rev-parse', 'origin/loreli'],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(localBase, originBase,
        'local loreli should match origin/loreli after checkout with custom base');

      // Should be on the PR branch
      const branch = execFileSync(
        'git', ['-C', cwd, 'branch', '--show-current'],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(branch, 'agent/issue-5');
    });

    it('re-scaffolds MCP configs after checkout so review agents keep CLI tool access', async function checkoutRescaffoldsMcp() {
      const bareRepo = join(root, 'checkout-rescaffold-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'checkout-rescaffold-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      await writeFile(join(setup, 'README.md'), 'main content');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      execFileSync('git', ['-C', setup, 'checkout', '-b', 'agent/issue-10']);
      await writeFile(join(setup, 'solution.js'), 'module.exports = 10;\n');
      execFileSync('git', ['-C', setup, 'add', '-A']);
      execFileSync('git', ['-C', setup, 'commit', '-m', 'feature']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'agent/issue-10']);

      const context = {
        session: 'session-checkout',
        agent: 'reviewer-0',
        repo: 'owner/repo',
        home: join(root, 'home')
      };
      const descriptors = lifecycleDescriptors();
      const cwd = await create(bareRepo, 'main', 'reviewer-0', root, context, descriptors);

      // Why this test exists:
      // checkout() also runs cleanScaffolding(). Without a restore step, reviewer
      // workspaces lose MCP config files and shell-based loreli CLI invocations
      // (`loreli tools ...`) fail with "Server \"loreli\" was not found."
      //
      // What this validates:
      // checkout() restores workspace scaffolding after switching to PR branches.
      await checkout(cwd, 'agent/issue-10', 'main', { context, descriptors });

      await assert.doesNotReject(readFile(join(cwd, '.mcp.json'), 'utf8'),
        '.mcp.json must be restored after checkout');
      await assert.doesNotReject(readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8'),
        '.cursor/mcp.json must be restored after checkout');
      await assert.doesNotReject(readFile(join(cwd, '.codex', 'config.toml'), 'utf8'),
        '.codex/config.toml must be restored after checkout');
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

  describe('#prune', function pruneSuite() {
    it('removes workspaces whose session marker does not match', async function removesStale() {
      const wsRoot = join(root, 'workspaces');

      // Create workspace with stale session marker
      const stale = join(wsRoot, 'loreli-stale-0');
      await mkdir(join(stale, '.loreli'), { recursive: true });
      await writeFile(join(stale, '.loreli', 'session'), 'old-session-id');

      // Create workspace with current session marker
      const current = join(wsRoot, 'loreli-current-0');
      await mkdir(join(current, '.loreli'), { recursive: true });
      await writeFile(join(current, '.loreli', 'session'), 'current-session-id');

      const removed = await prune('current-session-id', wsRoot);

      assert.ok(removed.includes('stale-0'), 'stale workspace should be pruned');
      assert.ok(!removed.includes('current-0'), 'current workspace should survive');

      await assert.rejects(stat(stale), { code: 'ENOENT' });
      assert.ok((await stat(current)).isDirectory());
    });

    it('removes workspaces with no session marker (legacy)', async function removesLegacy() {
      const wsRoot = join(root, 'workspaces-legacy');

      // Create workspace with no .loreli/session file
      const legacy = join(wsRoot, 'loreli-legacy-0');
      await mkdir(legacy, { recursive: true });
      await writeFile(join(legacy, 'README.md'), 'old');

      const removed = await prune('any-session', wsRoot);

      assert.ok(removed.includes('legacy-0'), 'legacy workspace should be pruned');
      await assert.rejects(stat(legacy), { code: 'ENOENT' });
    });

    it('returns empty array when no workspaces exist', async function noWorkspaces() {
      const wsRoot = join(root, 'empty-ws');
      await mkdir(wsRoot, { recursive: true });

      const removed = await prune('s1', wsRoot);
      assert.deepEqual(removed, []);
    });

    it('ignores non-loreli directories', async function ignoresNonLoreli() {
      const wsRoot = join(root, 'mixed-ws');

      // Create a non-loreli directory that should be left alone
      const other = join(wsRoot, 'other-project');
      await mkdir(other, { recursive: true });
      await writeFile(join(other, 'file.txt'), 'keep');

      // Create a loreli workspace with stale session
      const stale = join(wsRoot, 'loreli-agent-0');
      await mkdir(join(stale, '.loreli'), { recursive: true });
      await writeFile(join(stale, '.loreli', 'session'), 'old');

      const removed = await prune('current', wsRoot);

      assert.ok(removed.includes('agent-0'), 'stale loreli workspace should be pruned');
      assert.ok((await stat(other)).isDirectory(), 'non-loreli directory should survive');
    });

    it('returns empty array when workspaces directory does not exist', async function missingDir() {
      const removed = await prune('s1', join(root, 'nonexistent'));
      assert.deepEqual(removed, []);
    });

    it('prunes multiple stale workspaces in one call', async function pruneBatch() {
      const wsRoot = join(root, 'batch-ws');

      for (const name of ['agent-0', 'agent-1', 'agent-2']) {
        const dir = join(wsRoot, `loreli-${name}`);
        await mkdir(join(dir, '.loreli'), { recursive: true });
        await writeFile(join(dir, '.loreli', 'session'), 'old-session');
      }

      const keeper = join(wsRoot, 'loreli-keeper-0');
      await mkdir(join(keeper, '.loreli'), { recursive: true });
      await writeFile(join(keeper, '.loreli', 'session'), 'current');

      const removed = await prune('current', wsRoot);
      assert.equal(removed.length, 3);
      assert.ok((await stat(keeper)).isDirectory());
    });
  });

  describe('protect script integration', function protectIntegration() {
    it('protect.sh blocks write to .gitignore', async function blocksGitignore() {
      const cwd = join(root, 'protect-gitignore');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { file_path: '.gitignore' } });
      try {
        execFileSync('bash', ['.loreli/protect.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block write to .gitignore');
      }
    });

    it('protect.sh blocks write to ./.gitignore (normalization)', async function blocksNormalizedGitignore() {
      const cwd = join(root, 'protect-dotslash');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { file_path: './.gitignore' } });
      try {
        execFileSync('bash', ['.loreli/protect.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block write to ./.gitignore after normalization');
      }
    });

    it('protect.sh blocks write to src/../.gitignore (normalization)', async function blocksParentNormalization() {
      const cwd = join(root, 'protect-parent');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { file_path: 'src/../.gitignore' } });
      try {
        execFileSync('bash', ['.loreli/protect.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block write to src/../.gitignore after normalization');
      }
    });

    it('protect.sh blocks write to .loreli/deny.sh', async function blocksLoreliDir() {
      const cwd = join(root, 'protect-loreli');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { file_path: '.loreli/deny.sh' } });
      try {
        execFileSync('bash', ['.loreli/protect.sh'], { cwd, input, encoding: 'utf8' });
        assert.fail('should have exited with code 2');
      } catch (err) {
        assert.equal(err.status, 2, 'should block write to .loreli/ directory');
      }
    });

    it('protect.sh allows write to src/index.js', async function allowsNormalFile() {
      const cwd = join(root, 'protect-normal');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: ['gh'] });

      const input = JSON.stringify({ tool_input: { file_path: 'src/index.js' } });
      execFileSync('bash', ['.loreli/protect.sh'], { cwd, input, encoding: 'utf8' });
    });
  });

  describe('unconditional security scaffolding', function unconditionalSuite() {
    it('prepare() scaffolds deny.sh and protect.sh even when denied list is empty', async function scaffoldsWithEmptyDeny() {
      const cwd = join(root, 'unconditional-empty');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', denied: [] });

      const deny = await readFile(join(cwd, '.loreli', 'deny.sh'), 'utf8');
      assert.ok(deny.includes('#!/bin/bash'), 'deny.sh should exist with empty deny list');

      const protect = await readFile(join(cwd, '.loreli', 'protect.sh'), 'utf8');
      assert.ok(protect.includes('#!/bin/bash'), 'protect.sh should exist with empty deny list');
    });

    it('prepare() scaffolds Claude and Cursor hooks even without deny list', async function scaffoldsHooksWithoutDeny() {
      const cwd = join(root, 'unconditional-hooks');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r' });

      const claude = JSON.parse(await readFile(join(cwd, '.claude', 'settings.local.json'), 'utf8'));
      assert.ok(claude.hooks?.PreToolUse?.length > 0, 'Claude hooks should be scaffolded without deny list');

      const cursor = JSON.parse(await readFile(join(cwd, '.cursor', 'hooks.json'), 'utf8'));
      assert.ok(cursor.hooks?.beforeShellExecution?.length > 0, 'Cursor hooks should be scaffolded without deny list');
    });
  });

  describe('token removal from config files', function tokenRemovalSuite() {
    it('.mcp.json has Claude interpolation ref, no literal token', async function claudeInterpolation() {
      const cwd = join(root, 'no-token-mcp');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_FAKE_TOKEN_1234567890ab' });

      const content = await readFile(join(cwd, '.mcp.json'), 'utf8');
      assert.ok(content.includes('${GITHUB_TOKEN}'),
        '.mcp.json should have Claude Code interpolation ref');
      assert.ok(!content.includes('ghp_FAKE_TOKEN_1234567890ab'),
        '.mcp.json must not contain the literal token value');
    });

    it('.codex/config.toml has env_vars forwarding, no literal token', async function codexForwarding() {
      const cwd = join(root, 'no-token-toml');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_FAKE_TOKEN_1234567890ab' });

      const content = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
      assert.ok(content.includes('env_vars = ["GITHUB_TOKEN"]'),
        '.codex/config.toml should forward GITHUB_TOKEN via env_vars');
      assert.ok(!content.includes('ghp_FAKE_TOKEN_1234567890ab'),
        '.codex/config.toml must not contain the literal token value');
    });

    it('.codex/config.toml keeps env_vars in loreli server scope', async function codexEnvVarsScope() {
      /**
       * TTD regression guard:
       * Codex expects env_vars on the MCP server table. If a refactor
       * accidentally writes `env_vars` under `[mcp_servers.loreli.env]`,
       * token forwarding breaks and `loreli tools context` fails auth
       * even though the config file appears "correct" at a glance.
       *
       * This test locks down the ordering contract that keeps env_vars
       * in the parent table.
       */
      const cwd = join(root, 'token-scope-toml');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_FAKE_TOKEN_1234567890ab' });

      const content = await readFile(join(cwd, '.codex', 'config.toml'), 'utf8');
      const envVars = content.indexOf('env_vars = ["GITHUB_TOKEN"]');
      const envTable = content.indexOf('[mcp_servers.loreli.env]');

      assert.ok(envVars !== -1, 'env_vars forwarding must be present');
      assert.ok(envTable !== -1, 'context scaffold should include loreli env table');
      assert.ok(envVars < envTable,
        'env_vars must be declared before [mcp_servers.loreli.env] so it stays in server scope');
    });

    it('.cursor/mcp.json keeps interpolation plus envFile fallback, no literal token', async function cursorEnvFallbacks() {
      /**
       * TTD regression guard:
       * Cursor token propagation previously depended on envFile only.
       * We now intentionally keep both `${env:GITHUB_TOKEN}` and
       * `.git/loreli.env` so either startup path can authenticate MCP
       * calls without writing secrets into committed config files.
       */
      const cwd = join(root, 'no-token-cursor');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token: 'ghp_FAKE_TOKEN_1234567890ab' });

      const parsed = JSON.parse(await readFile(join(cwd, '.cursor', 'mcp.json'), 'utf8'));
      assert.equal(parsed.mcpServers?.loreli?.envFile, '.git/loreli.env',
        '.cursor/mcp.json should reference .git/loreli.env via envFile');
      assert.ok(!Object.hasOwn(parsed.mcpServers?.loreli?.env ?? {}, 'GITHUB_TOKEN'),
        'cursor scaffold must not include GITHUB_TOKEN in env — relies on envFile only');
      assert.ok(!JSON.stringify(parsed).includes('ghp_FAKE_TOKEN_1234567890ab'),
        '.cursor/mcp.json must not contain the literal token value');
    });

    it('credential helper references $GITHUB_TOKEN env var, not literal token', async function credentialEnvVar() {
      const bareRepo = join(root, 'cred-env-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'cred-env-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      execFileSync('git', ['-C', setup, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const ctx = { session: 's1', agent: 'cred-env-agent', repo: 'o/r', token: 'ghp_LITERAL_TOKEN_SHOULD_NOT_APPEAR' };
      const cwd = await create(bareRepo, 'main', 'cred-env-agent', root, ctx);

      const helper = await readFile(join(cwd, '.loreli', 'git-credential.sh'), 'utf8');
      assert.ok(helper.includes('$GITHUB_TOKEN'), 'credential helper should use env var expansion');
      assert.ok(!helper.includes('ghp_LITERAL_TOKEN_SHOULD_NOT_APPEAR'), 'credential helper must not contain literal token');
    });
  });

  describe('gitignore merging', function gitignoreMergeSuite() {
    it('prepare() preserves existing .gitignore content', async function preservesExisting() {
      const cwd = join(root, 'gitignore-preserve');
      await mkdir(cwd, { recursive: true });
      await writeFile(join(cwd, '.gitignore'), 'node_modules/\ndist/\n*.log\n');

      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r' });

      const content = await readFile(join(cwd, '.gitignore'), 'utf8');
      assert.ok(content.includes('node_modules/'), 'should preserve node_modules/');
      assert.ok(content.includes('dist/'), 'should preserve dist/');
      assert.ok(content.includes('*.log'), 'should preserve *.log');
      assert.ok(content.includes('.loreli/'), 'should add loreli rules');
    });

    it('prepare() does not duplicate loreli entries on re-run', async function noDuplicates() {
      const cwd = join(root, 'gitignore-dedup');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r' });
      const first = await readFile(join(cwd, '.gitignore'), 'utf8');

      await prepare(cwd, { session: 's2', agent: 'a2', repo: 'o/r' });
      const second = await readFile(join(cwd, '.gitignore'), 'utf8');

      const count = (second.match(/\.loreli\//g) || []).length;
      assert.equal(count, 1, 'should not duplicate .loreli/ entry on re-run');
    });

    it('prepare() includes node_modules/ and .secretlintrc.json in loreli gitignore block', async function includesSecretlint() {
      const cwd = join(root, 'gitignore-secretlint');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r' });

      const content = await readFile(join(cwd, '.gitignore'), 'utf8');
      assert.ok(content.includes('node_modules/'), 'should include node_modules/');
      assert.ok(content.includes('.secretlintrc'), 'should include .secretlintrc');
    });
  });

  describe('workspace leakage', function leakageSuite() {
    /**
     * Recursively collect all file paths under a directory, excluding
     * specified directory names.
     *
     * @param {string} dir - Directory to scan.
     * @param {string[]} [exclude] - Directory names to skip.
     * @returns {Promise<string[]>} Absolute paths of all files.
     */
    async function allFiles(dir, exclude = []) {
      const entries = await readdir(dir, { withFileTypes: true });
      const files = [];
      for (const entry of entries) {
        if (exclude.includes(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...await allFiles(full, exclude));
        } else {
          files.push(full);
        }
      }
      return files;
    }

    it('prepare() with token context leaks no literal token value into any workspace file', async function noTokenValueInPrepare() {
      const token = 'ghp_FAKE_TOKEN_FOR_TESTING_1234567890ab';
      const cwd = join(root, 'leakage-prepare');
      await prepare(cwd, { session: 's1', agent: 'a1', repo: 'o/r', token });

      const files = await allFiles(cwd, ['.git']);
      for (const file of files) {
        const content = await readFile(file, 'utf8');
        assert.ok(!content.includes(token),
          `${file} must not contain the literal token value`);
      }
    });

    it('create() with full context leaks no token outside .git/', async function noTokenInCreate() {
      const token = 'ghp_FAKE_TOKEN_FOR_TESTING_1234567890ab';
      const bareRepo = join(root, 'leakage-create-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'leakage-create-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      execFileSync('git', ['-C', setup, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const ctx = { session: 's1', agent: 'leak-agent', repo: 'o/r', token, home: root };
      const cwd = await create(bareRepo, 'main', 'leak-agent', root, ctx);

      const files = await allFiles(cwd, ['.git']);
      for (const file of files) {
        const content = await readFile(file, 'utf8');
        assert.ok(!content.includes(token), `${file} must not contain the token`);
      }
    });

    it('create() token is in .git/config remote URL (expected) but nowhere else', async function tokenOnlyInGitConfig() {
      const token = 'ghp_FAKE_TOKEN_FOR_TESTING_1234567890ab';
      const bareRepo = join(root, 'leakage-gitconfig-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'leakage-gitconfig-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      execFileSync('git', ['-C', setup, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const ctx = { session: 's1', agent: 'gitcfg-agent', repo: 'o/r', token, home: root };
      const cwd = await create(bareRepo, 'main', 'gitcfg-agent', root, ctx);

      const gitConfig = await readFile(join(cwd, '.git', 'config'), 'utf8');
      assert.ok(gitConfig.includes(token), '.git/config should contain token in remote URL');

      const files = await allFiles(cwd, ['.git']);
      for (const file of files) {
        const content = await readFile(file, 'utf8');
        assert.ok(!content.includes(token), `${file} outside .git/ must not contain the token`);
      }
    });
  });

  describe('secretlint integration', function secretlintSuite() {
    /** @type {string} Project root where secretlint is installed. */
    const projectRoot = join(import.meta.dirname, '..', '..', '..');

    it('commitAndPush() throws when staged files contain secrets', async function blocksSecrets() {
      const bareRepo = join(root, 'secretlint-block-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'secretlint-block-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      execFileSync('git', ['-C', setup, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const { commitAndPush } = await import('../src/index.js');
      const cwd = await create(bareRepo, 'main', 'secret-agent', root);

      // Symlink project node_modules so workspace has secretlint available
      await symlink(join(projectRoot, 'node_modules'), join(cwd, 'node_modules'));

      // secretlint-disable-next-line -- fixture includes a fake token to verify leak blocking.
      await writeFile(join(cwd, 'leaked.env'), 'GITHUB_TOKEN=ghp_0123456789abcdef0123456789abcdef01234567\n');

      await assert.rejects(
        commitAndPush(cwd, 'feat: oops'),
        { message: /secretlint/ },
        'commitAndPush should reject when secrets are detected'
      );
    });

    it('commitAndPush() succeeds for clean files', async function allowsClean() {
      const bareRepo = join(root, 'secretlint-clean-bare.git');
      execFileSync('git', ['init', '--bare', bareRepo]);
      const setup = join(root, 'secretlint-clean-setup');
      execFileSync('git', ['clone', bareRepo, setup]);
      execFileSync('git', ['-C', setup, 'commit', '--allow-empty', '-m', 'initial']);
      execFileSync('git', ['-C', setup, 'push', 'origin', 'main']);

      const { commitAndPush } = await import('../src/index.js');
      const cwd = await create(bareRepo, 'main', 'clean-agent', root);

      await writeFile(join(cwd, 'solution.js'), 'module.exports = x => x + 1;\n');

      const result = await commitAndPush(cwd, 'feat: solution');
      assert.ok(result.sha, 'should commit successfully');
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
      assert.ok(CODEX_TOML.includes('env_vars = ["GITHUB_TOKEN"]'));
    });

    it('ENTRY has command and args', function entryShape() {
      assert.equal(ENTRY.command, 'npx');
      assert.deepEqual(ENTRY.args, ['loreli', 'mcp']);
    });

  });
});
