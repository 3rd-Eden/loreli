import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
