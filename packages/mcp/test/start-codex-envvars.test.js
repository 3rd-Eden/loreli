import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCodexEnvVars } from '../src/tools/start.js';

describe('start codex env_vars normalization', function startCodexEnvVars() {
  it('adds env_vars to loreli table when missing', function addsMissingEnvVars() {
    /**
     * TTD regression guard:
     * Existing repos may already contain `.codex/config.toml` with a
     * loreli MCP section but without token forwarding. start() must
     * repair that file in place so Codex can authenticate context
     * operations without requiring manual config edits.
     */
    const source = [
      '[mcp_servers.loreli]',
      'command = "npx"',
      'args = ["loreli", "mcp"]',
      '',
      '[mcp_servers.loreli.env]',
      'LORELI_SESSION = "s1"',
      ''
    ].join('\n');

    const updated = normalizeCodexEnvVars(source);
    assert.ok(updated, 'normalization should update missing env_vars');
    assert.ok(updated.includes('env_vars = ["GITHUB_TOKEN"]'));
    assert.ok(updated.indexOf('env_vars = ["GITHUB_TOKEN"]') < updated.indexOf('[mcp_servers.loreli.env]'),
      'env_vars must live in the parent loreli table');
  });

  it('moves misplaced env_vars out of loreli.env table', function movesMisplacedEnvVars() {
    const source = [
      '[mcp_servers.loreli]',
      'command = "npx"',
      'args = ["loreli", "mcp"]',
      '',
      '[mcp_servers.loreli.env]',
      'LORELI_SESSION = "s1"',
      'env_vars = ["GITHUB_TOKEN"]',
      ''
    ].join('\n');

    const updated = normalizeCodexEnvVars(source);
    assert.ok(updated, 'normalization should repair misplaced env_vars');

    const envTable = updated.indexOf('[mcp_servers.loreli.env]');
    const envVars = updated.indexOf('env_vars = ["GITHUB_TOKEN"]');
    assert.ok(envVars !== -1, 'repaired content should include env_vars');
    assert.ok(envVars < envTable, 'env_vars should be before loreli.env table');

    const envBody = updated.slice(envTable);
    assert.ok(!envBody.includes('env_vars = ["GITHUB_TOKEN"]'),
      'env table must not contain env_vars after repair');
  });

  it('returns null when file is already correct', function noChangeWhenCorrect() {
    const source = [
      '[mcp_servers.loreli]',
      'command = "npx"',
      'args = ["loreli", "mcp"]',
      'env_vars = ["GITHUB_TOKEN"]',
      '',
      '[mcp_servers.loreli.env]',
      'LORELI_SESSION = "s1"',
      ''
    ].join('\n');

    const updated = normalizeCodexEnvVars(source);
    assert.equal(updated, null, 'no rewrite should happen when config is already correct');
  });
});
