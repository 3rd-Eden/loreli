import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, stat, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { Storage } from '../src/index.js';

/**
 * Integration tests for the Storage class.
 *
 * These exercise real filesystem operations — no mocks, no stubs.
 * Each test gets a fresh temp directory to avoid cross-contamination.
 */
describe('loreli/session', { concurrency: 1 }, function loreliSession() {
  let tmpDir;

  beforeEach(async function setup() {
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-session-test-'));
  });

  afterEach(async function teardown() {
    await rm(tmpDir, { recursive: true, force: true });
  });

  describe('constructor', function constructor() {
    it('defaults home to ~/.loreli', function defaultsHome() {
      const s = new Storage();
      assert.ok(s.home.endsWith('.loreli'));
    });

    it('accepts a custom home directory', function customHome() {
      const s = new Storage({ home: '/tmp/custom' });
      assert.equal(s.home, '/tmp/custom');
    });

    it('respects LORELI_HOME env var', function envHome() {
      const saved = process.env.LORELI_HOME;
      try {
        process.env.LORELI_HOME = '/tmp/env-loreli';
        const s = new Storage();
        assert.equal(s.home, '/tmp/env-loreli');
      } finally {
        if (saved === undefined) delete process.env.LORELI_HOME;
        else process.env.LORELI_HOME = saved;
      }
    });

    it('opts.home takes precedence over env var', function optsPrecedence() {
      const saved = process.env.LORELI_HOME;
      try {
        process.env.LORELI_HOME = '/tmp/env-loreli';
        const s = new Storage({ home: '/tmp/opts-loreli' });
        assert.equal(s.home, '/tmp/opts-loreli');
      } finally {
        if (saved === undefined) delete process.env.LORELI_HOME;
        else process.env.LORELI_HOME = saved;
      }
    });
  });

  describe('#init', function init() {
    it('creates the session directory structure', async function createsStructure() {
      const s = new Storage({ home: tmpDir });
      await s.init('test-session');

      const agentsDir = join(tmpDir, 'sessions', 'test-session', 'agents');
      const logsDir = join(tmpDir, 'sessions', 'test-session', 'logs');
      assert.ok((await stat(agentsDir)).isDirectory());
      assert.ok((await stat(logsDir)).isDirectory());
    });

    it('writes config.json with session metadata', async function writesConfig() {
      const s = new Storage({ home: tmpDir });
      await s.init('cfg-test', { repo: 'owner/repo' });

      const configPath = join(tmpDir, 'sessions', 'cfg-test', 'config.json');
      const data = JSON.parse(await readFile(configPath, 'utf8'));
      assert.equal(data.id, 'cfg-test');
      assert.equal(data.repo, 'owner/repo');
      assert.ok(data.created);
    });

    it('returns the session ID', async function returnsId() {
      const s = new Storage({ home: tmpDir });
      const id = await s.init('return-test');
      assert.equal(id, 'return-test');
    });

    it('redacts github.token from persisted config', async function redactsToken() {
      const s = new Storage({ home: tmpDir });
      await s.init('token-test', {
        repo: 'owner/repo',
        github: { token: 'ghp_secret123' }
      });

      const configPath = join(tmpDir, 'sessions', 'token-test', 'config.json');
      const data = JSON.parse(await readFile(configPath, 'utf8'));
      assert.equal(data.github?.token, undefined, 'github.token must not be persisted');
      assert.equal(data.repo, 'owner/repo', 'other config values should survive');
    });

    it('preserves other github config keys when redacting token', async function preservesGithubKeys() {
      const s = new Storage({ home: tmpDir });
      await s.init('github-other', {
        github: { token: 'ghp_secret', someOther: 'keep' }
      });

      const configPath = join(tmpDir, 'sessions', 'github-other', 'config.json');
      const data = JSON.parse(await readFile(configPath, 'utf8'));
      assert.equal(data.github?.token, undefined);
      assert.equal(data.github?.someOther, 'keep');
    });

    it('is idempotent — calling twice does not throw', async function idempotent() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      await s.init('s1');
      assert.ok(true);
    });
  });

  describe('#save', function save() {
    it('writes agent state as JSON', async function writesJson() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      await s.save('s1', 'optimus-0', { identity: { name: 'optimus-0' }, state: 'working' });

      const filePath = join(tmpDir, 'sessions', 's1', 'agents', 'optimus-0.json');
      const data = JSON.parse(await readFile(filePath, 'utf8'));
      assert.equal(data.identity.name, 'optimus-0');
      assert.equal(data.state, 'working');
    });

    it('overwrites existing agent file', async function overwrites() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      await s.save('s1', 'a', { state: 'idle' });
      await s.save('s1', 'a', { state: 'working' });

      const data = await s.load('s1', 'a');
      assert.equal(data.state, 'working');
    });
  });

  describe('#load', function load() {
    it('reads and parses agent state from disk', async function reads() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      await s.save('s1', 'optimus-0', { identity: { name: 'optimus-0' }, paneId: '%3' });

      const data = await s.load('s1', 'optimus-0');
      assert.equal(data.identity.name, 'optimus-0');
      assert.equal(data.paneId, '%3');
    });

    it('returns null for a nonexistent agent', async function returnsNull() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      const data = await s.load('s1', 'ghost');
      assert.equal(data, null);
    });

    it('returns null when session does not exist', async function missingSession() {
      const s = new Storage({ home: tmpDir });
      const data = await s.load('nonexistent', 'ghost');
      assert.equal(data, null);
    });
  });

  describe('#agents', function agents() {
    it('lists all agents in a session', async function listsAll() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      await s.save('s1', 'agent-a', { name: 'agent-a' });
      await s.save('s1', 'agent-b', { name: 'agent-b' });

      const list = await s.agents('s1');
      assert.equal(list.length, 2);
      assert.ok(list.includes('agent-a'));
      assert.ok(list.includes('agent-b'));
    });

    it('returns empty array for missing session', async function empty() {
      const s = new Storage({ home: tmpDir });
      const list = await s.agents('nonexistent');
      assert.deepEqual(list, []);
    });

    it('returns empty array for session with no agents', async function noAgents() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      const list = await s.agents('s1');
      assert.deepEqual(list, []);
    });
  });

  describe('#sessions', function sessions() {
    it('lists all session IDs', async function listsAll() {
      const s = new Storage({ home: tmpDir });
      await s.init('s1');
      await s.init('s2');
      await s.init('s3');

      const list = await s.sessions();
      assert.ok(list.length >= 3);
      assert.ok(list.includes('s1'));
      assert.ok(list.includes('s2'));
      assert.ok(list.includes('s3'));
    });

    it('returns empty array when no sessions exist', async function empty() {
      const s = new Storage({ home: tmpDir });
      const list = await s.sessions();
      assert.deepEqual(list, []);
    });
  });

  describe('#sessionDir', function sessionDir() {
    it('returns the correct path', function correctPath() {
      const s = new Storage({ home: '/tmp/loreli' });
      assert.equal(s.sessionDir('abc'), '/tmp/loreli/sessions/abc');
    });

    it('is used by init, save, and load', async function usedByOthers() {
      const s = new Storage({ home: tmpDir });
      const id = 'dir-test';
      const expected = join(tmpDir, 'sessions', id);
      assert.equal(s.sessionDir(id), expected);

      await s.init(id);
      assert.ok((await stat(expected)).isDirectory());
    });
  });

  describe('#remove', function remove() {
    it('deletes a session directory and all its contents', async function deletesSession() {
      const s = new Storage({ home: tmpDir });
      await s.init('doomed');
      await s.save('doomed', 'agent-a', { state: 'working' });

      await s.remove('doomed');

      await assert.rejects(
        stat(s.sessionDir('doomed')),
        { code: 'ENOENT' },
        'session directory should be removed'
      );
    });

    it('does not throw when session does not exist', async function missingSession() {
      const s = new Storage({ home: tmpDir });
      await s.remove('ghost');
    });

    it('does not affect other sessions', async function isolatedRemoval() {
      const s = new Storage({ home: tmpDir });
      await s.init('keep');
      await s.init('remove-me');

      await s.remove('remove-me');

      const list = await s.sessions();
      assert.ok(list.includes('keep'), 'kept session should survive');
      assert.ok(!list.includes('remove-me'), 'removed session should be gone');
    });
  });

  describe('#prune', function prune() {
    it('removes sessions older than maxAge', async function removesOld() {
      const s = new Storage({ home: tmpDir });

      // Create an "old" session by writing a backdated config.json
      await s.init('old-session');
      const oldConfig = join(s.sessionDir('old-session'), 'config.json');
      const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      await writeFile(oldConfig, JSON.stringify({ id: 'old-session', created: past }));

      // Create a "fresh" session
      await s.init('fresh-session');

      const removed = await s.prune(60 * 60 * 1000);

      assert.ok(removed.includes('old-session'), 'old session should be pruned');
      assert.ok(!removed.includes('fresh-session'), 'fresh session should survive');

      const list = await s.sessions();
      assert.ok(!list.includes('old-session'));
      assert.ok(list.includes('fresh-session'));
    });

    it('returns empty array when no sessions are expired', async function noneExpired() {
      const s = new Storage({ home: tmpDir });
      await s.init('recent');

      const removed = await s.prune(60 * 60 * 1000);
      assert.deepEqual(removed, []);
    });

    it('returns empty array when no sessions exist', async function noSessions() {
      const s = new Storage({ home: tmpDir });
      const removed = await s.prune(1000);
      assert.deepEqual(removed, []);
    });

    it('handles sessions with missing or invalid config.json gracefully', async function invalidConfig() {
      const s = new Storage({ home: tmpDir });

      // Create a session directory with no config.json
      const dir = s.sessionDir('broken');
      await mkdir(join(dir, 'agents'), { recursive: true });

      // Create a session with garbage config
      const dir2 = s.sessionDir('garbage');
      await mkdir(join(dir2, 'agents'), { recursive: true });
      await writeFile(join(dir2, 'config.json'), 'not json');

      // Create a valid fresh session
      await s.init('valid');

      const removed = await s.prune(60 * 60 * 1000);

      // Broken/garbage sessions should be pruned (no valid timestamp = assume stale)
      assert.ok(removed.includes('broken'), 'session with missing config should be pruned');
      assert.ok(removed.includes('garbage'), 'session with invalid config should be pruned');
      assert.ok(!removed.includes('valid'), 'valid session should survive');
    });

    it('prunes multiple expired sessions in one call', async function pruneBatch() {
      const s = new Storage({ home: tmpDir });

      const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      for (const id of ['old-1', 'old-2', 'old-3']) {
        await s.init(id);
        await writeFile(
          join(s.sessionDir(id), 'config.json'),
          JSON.stringify({ id, created: past })
        );
      }

      await s.init('keeper');

      const removed = await s.prune(60 * 60 * 1000);
      assert.equal(removed.length, 3);
      assert.ok(removed.includes('old-1'));
      assert.ok(removed.includes('old-2'));
      assert.ok(removed.includes('old-3'));
    });
  });

  describe('#sweep', function sweep() {
    it('removes known stray files from the loreli home root', async function removesStrayFiles() {
      const s = new Storage({ home: tmpDir });

      // Create stray files that should not be at root level
      await writeFile(join(tmpDir, 'mcp-ready'), '12345');
      await writeFile(join(tmpDir, 'some-other-file.tmp'), 'junk');

      const removed = await s.sweep();

      assert.ok(removed.includes('mcp-ready'), 'mcp-ready should be swept');
      await assert.rejects(stat(join(tmpDir, 'mcp-ready')), { code: 'ENOENT' });

      // Non-stray files should survive
      assert.ok((await stat(join(tmpDir, 'some-other-file.tmp'))).isFile());
    });

    it('returns empty array when no stray files exist', async function noStrays() {
      const s = new Storage({ home: tmpDir });
      const removed = await s.sweep();
      assert.deepEqual(removed, []);
    });

    it('does not remove directories (sessions, workspaces, repos)', async function preservesDirs() {
      const s = new Storage({ home: tmpDir });
      await mkdir(join(tmpDir, 'sessions'), { recursive: true });
      await mkdir(join(tmpDir, 'workspaces'), { recursive: true });
      await mkdir(join(tmpDir, 'repos'), { recursive: true });

      await s.sweep();

      assert.ok((await stat(join(tmpDir, 'sessions'))).isDirectory());
      assert.ok((await stat(join(tmpDir, 'workspaces'))).isDirectory());
      assert.ok((await stat(join(tmpDir, 'repos'))).isDirectory());
    });
  });

  describe('#atomic', function atomic() {
    it('writes content atomically via temp file', async function writesAtomically() {
      const s = new Storage({ home: tmpDir });
      const target = join(tmpDir, 'atomic-test.txt');
      await s.atomic(target, 'hello');

      const content = await readFile(target, 'utf8');
      assert.equal(content, 'hello');
    });

    it('does not leave a .tmp file behind', async function noTmpFile() {
      const s = new Storage({ home: tmpDir });
      const target = join(tmpDir, 'atomic-clean.txt');
      await s.atomic(target, 'data');

      const files = await readdir(tmpDir);
      assert.ok(!files.includes('atomic-clean.txt.tmp'));
    });
  });
});
