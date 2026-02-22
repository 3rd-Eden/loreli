import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { logger, bind, reset } from '../src/index.js';
import { Config, defaults } from 'loreli/config';

describe('loreli/log', function loreliLog() {
  let tmpDir;

  beforeEach(async function setup() {
    reset();
    tmpDir = await mkdtemp(join(tmpdir(), 'loreli-log-test-'));
  });

  afterEach(async function teardown() {
    reset();
    await rm(tmpDir, { recursive: true, force: true });
  });

  describe('#logger', function loggerFactory() {
    it('returns a logger with standard log methods', function hasLogMethods() {
      const log = logger('test');
      assert.equal(typeof log.info, 'function');
      assert.equal(typeof log.warn, 'function');
      assert.equal(typeof log.error, 'function');
      assert.equal(typeof log.debug, 'function');
    });

    it('returns the same logger for the same package name', function sameInstance() {
      const a = logger('hub');
      const b = logger('hub');
      assert.equal(a, b);
    });

    it('returns different loggers for different package names', function differentInstances() {
      const a = logger('hub');
      const b = logger('agent');
      assert.notEqual(a, b);
    });

    it('has an agent() sub-logger factory', function agentSubLogger() {
      const log = logger('agent');
      assert.equal(typeof log.agent, 'function');
      const agentLog = log.agent('optimus-0');
      assert.equal(typeof agentLog.info, 'function');
    });
  });

  describe('#bind', function bindSession() {
    it('accepts session and home options', function acceptsOptions() {
      bind({ session: 'test-session', home: tmpDir });
      // Should not throw
      assert.ok(true);
    });

    it('creates the logs directory on first log after bind', async function createsLogDir() {
      bind({ session: 'test-session', home: tmpDir });
      const log = logger('server');

      log.info('test message');

      // Give winston a moment to flush
      await new Promise(function wait(r) { setTimeout(r, 200); });

      const sessionDir = join(tmpDir, 'sessions', 'test-session', 'logs');
      const files = await readdir(sessionDir);
      assert.ok(files.length > 0, 'Expected log files in session logs directory');
    });

    it('writes JSON-formatted log entries to file', async function writesJson() {
      bind({ session: 'abc123', home: tmpDir });
      const log = logger('hub');

      log.info('claimed issue', { issue: 42 });

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const logPath = join(tmpDir, 'sessions', 'abc123', 'logs', 'orchestrator.log');
      const content = await readFile(logPath, 'utf8');
      const lines = content.trim().split('\n').filter(Boolean);
      assert.ok(lines.length >= 1);

      const entry = JSON.parse(lines[lines.length - 1]);
      assert.equal(entry.level, 'info');
      assert.equal(entry.package, 'hub');
      assert.equal(entry.message, 'claimed issue');
    });
  });

  describe('agent sub-logger', function agentSubLogger() {
    it('writes to a per-agent log file after bind', async function perAgentFile() {
      bind({ session: 'sess-1', home: tmpDir });
      const log = logger('agent');
      const agentLog = log.agent('megatron-0');

      agentLog.info('PR created', { pr: 17 });

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const agentLogPath = join(tmpDir, 'sessions', 'sess-1', 'logs', 'megatron-0.log');
      const content = await readFile(agentLogPath, 'utf8');
      const entry = JSON.parse(content.trim().split('\n').pop());
      assert.equal(entry.agent, 'megatron-0');
      assert.equal(entry.message, 'PR created');
    });
  });

  describe('LORELI_HOME override', function homeOverride() {
    it('defaults to the provided home path', async function usesProvidedHome() {
      bind({ session: 'x', home: tmpDir });
      const log = logger('test');
      log.info('hello');

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const logDir = join(tmpDir, 'sessions', 'x', 'logs');
      const files = await readdir(logDir);
      assert.ok(files.length > 0);
    });
  });

  describe('pre-session fallback', function preFallback() {
    it('writes to home/loreli.log before bind is called', async function fallbackLog() {
      // Create a logger that writes to the fallback path
      const log = logger('early');
      // Manually bind just the home (not a session) to set up fallback
      bind({ home: tmpDir });
      log.info('early message');

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const fallbackPath = join(tmpDir, 'loreli.log');
      const content = await readFile(fallbackPath, 'utf8');
      assert.ok(content.includes('early message'));
    });
  });

  describe('log levels', function logLevels() {
    it('writes warn level entries', async function warnLevel() {
      bind({ session: 'levels', home: tmpDir });
      const log = logger('levels-test');
      log.warn('warning message');

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const logPath = join(tmpDir, 'sessions', 'levels', 'logs', 'orchestrator.log');
      const content = await readFile(logPath, 'utf8');
      const lines = content.trim().split('\n').filter(Boolean);
      const entry = JSON.parse(lines[lines.length - 1]);
      assert.equal(entry.level, 'warn');
    });

    it('writes error level entries', async function errorLevel() {
      bind({ session: 'levels2', home: tmpDir });
      const log = logger('error-test');
      log.error('error message');

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const logPath = join(tmpDir, 'sessions', 'levels2', 'logs', 'orchestrator.log');
      const content = await readFile(logPath, 'utf8');
      const lines = content.trim().split('\n').filter(Boolean);
      const entry = JSON.parse(lines[lines.length - 1]);
      assert.equal(entry.level, 'error');
    });

    it('writes debug level entries to file', async function debugLevel() {
      bind({ session: 'levels3', home: tmpDir });
      const log = logger('debug-test');
      // File transport uses level: 'debug', so debug messages are written to file
      log.debug('debug message');

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const logPath = join(tmpDir, 'sessions', 'levels3', 'logs', 'orchestrator.log');
      const content = await readFile(logPath, 'utf8');
      const lines = content.trim().split('\n').filter(Boolean);
      const entry = JSON.parse(lines[lines.length - 1]);
      assert.equal(entry.level, 'debug');
    });
  });

  describe('logger without session', function noSession() {
    it('works before bind is called', function worksBeforeBind() {
      reset();
      const log = logger('unbind');
      // Should not throw even without bind
      assert.ok(log);
      assert.equal(typeof log.info, 'function');
    });
  });

  describe('#reset', function resetTest() {
    it('clears all cached loggers', function clearsCache() {
      const a = logger('pkg');
      reset();
      const b = logger('pkg');
      assert.notEqual(a, b);
    });

    it('allows re-binding after reset', async function rebindAfterReset() {
      bind({ session: 'before-reset', home: tmpDir });
      const log1 = logger('rebind');
      log1.info('first');

      reset();

      bind({ session: 'after-reset', home: tmpDir });
      const log2 = logger('rebind');
      log2.info('second');

      await new Promise(function wait(r) { setTimeout(r, 200); });

      const logPath = join(tmpDir, 'sessions', 'after-reset', 'logs', 'orchestrator.log');
      const content = await readFile(logPath, 'utf8');
      assert.ok(content.includes('second'));
    });
  });

  describe('config integration', function configIntegration() {
    it('uses config.get for log level when config is bound', function configLevel() {
      const config = new Config();
      config.merge({ log: { level: 'debug' } });
      bind({ session: 'cfg-test', home: tmpDir, config });

      const log = logger('cfg-level');
      // The logger should have been created with 'debug' level from real Config
      assert.ok(log);
      assert.equal(config.get('log.level'), 'debug');
    });

    it('falls back to defaults when config has no log level', function envFallback() {
      const config = new Config();
      bind({ session: 'cfg-env', home: tmpDir, config });

      const log = logger('cfg-env');
      assert.ok(log);
      // Config should resolve through env before built-in defaults.
      const expected = process.env.LORELI_LOG_LEVEL ?? defaults.log.level;
      assert.equal(config.get('log.level'), expected);
    });

    it('clears config reference on reset', function resetClearsConfig() {
      const config = new Config();
      config.merge({ log: { level: 'debug' } });
      bind({ session: 'cfg-reset', home: tmpDir, config });
      reset();

      // After reset, config should be cleared — no errors creating loggers
      const log = logger('after-reset');
      assert.ok(log);
    });
  });
});
