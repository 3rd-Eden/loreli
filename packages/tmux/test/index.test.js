import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Tmux } from '../src/index.js';

/**
 * Integration tests for the Tmux class.
 *
 * These exercise the real tmux binary — no mocks, no stubs, no fakes.
 * Each test creates real sessions, panes, and processes.
 *
 * Session names are PID-scoped to prevent collisions when multiple
 * test runs execute in parallel.
 *
 * IMPORTANT: Tests are sequential ({ concurrency: 1 }) because they
 * share a tmux server. Concurrent creates/kills on the same session
 * name would race.
 */

const SESSION = `loreli-test-${process.pid}`;

describe('loreli/tmux', { concurrency: 1 }, function loreliTmux() {
  let tmux;

  before(function setup(t) {
    if (!Tmux.available()) {
      t.skip('tmux not available');
      return;
    }
    tmux = new Tmux();
  });

  // ── Static ──────────────────────────────────────────────

  describe('.available', function available() {
    it('returns a boolean indicating tmux is on PATH', function checksPath() {
      const result = Tmux.available();
      assert.equal(typeof result, 'boolean');
    });
  });

  describe('constructor', function constructor() {
    it('creates an instance when tmux is installed', function createsInstance() {
      const t = new Tmux();
      assert.ok(t instanceof Tmux);
    });
  });

  // ── Session lifecycle ───────────────────────────────────

  describe('session lifecycle', function sessionLifecycle() {
    afterEach(async function cleanup() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    describe('#create', function create() {
      it('creates a new tmux session', async function createsSession() {
        await tmux.create(SESSION);
        const exists = await tmux.has(SESSION);
        assert.equal(exists, true);
      });

      it('throws when session name already exists', async function throwsOnDuplicate() {
        await tmux.create(SESSION);
        await assert.rejects(
          () => tmux.create(SESSION),
          { message: /already exists/ }
        );
      });

      it('rejects unsafe session names', async function createRejectsUnsafe() {
        const t = new Tmux();
        await assert.rejects(
          () => t.create('foo bar'),
          /Invalid session name/
        );
        await assert.rejects(
          () => t.create('foo/bar'),
          /Invalid session name/
        );
        await assert.rejects(
          () => t.create(''),
          /Invalid session name/
        );
      });
    });

    describe('#kill', function kill() {
      it('kills an existing session', async function killsSession() {
        await tmux.create(SESSION);
        await tmux.kill(SESSION);
        const exists = await tmux.has(SESSION);
        assert.equal(exists, false);
      });

      it('throws when session does not exist', async function throwsOnMissing() {
        await assert.rejects(
          () => tmux.kill('nonexistent-session-loreli-test'),
          function isError(err) { return err instanceof Error; }
        );
      });
    });

    describe('#list', function list() {
      it('returns an array containing the created session', async function listsSessions() {
        await tmux.create(SESSION);
        const sessions = await tmux.list();
        assert.ok(Array.isArray(sessions));
        assert.ok(sessions.includes(SESSION));
      });

      it('does not include a killed session', async function excludesKilled() {
        try { await tmux.kill(SESSION); } catch { /* ignore */ }
        const sessions = await tmux.list();
        assert.ok(!sessions.includes(SESSION));
      });
    });

    describe('#has', function has() {
      it('returns true for an existing session', async function existingSession() {
        await tmux.create(SESSION);
        assert.equal(await tmux.has(SESSION), true);
      });

      it('returns false for a non-existing session', async function missingSession() {
        assert.equal(await tmux.has('nonexistent-session-loreli-test'), false);
      });
    });

    describe('kill→recreate race', function killRecreate() {
      it('can recreate a session immediately after killing it', async function immediateRecreate() {
        await tmux.create(SESSION);
        await tmux.kill(SESSION);
        // This is the exact pattern resetTestSession() uses — the session
        // name must be available immediately after kill returns.
        await tmux.create(SESSION);
        assert.equal(await tmux.has(SESSION), true);
      });

      it('survives 10 rapid kill→recreate cycles', async function rapidCycles() {
        for (let i = 0; i < 10; i++) {
          try { await tmux.kill(SESSION); } catch { /* may not exist on first */ }
          await tmux.create(SESSION);
          assert.equal(await tmux.has(SESSION), true, `cycle ${i} failed`);
        }
      });
    });
  });

  // ── Pane management (split) ─────────────────────────────

  describe('pane management (split)', function paneManagement() {
    before(async function setup() {
      await tmux.create(SESSION);
    });

    after(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    describe('#split', function split() {
      it('creates a new pane and returns a pane ID', async function createsPane() {
        const paneId = await tmux.split(SESSION);
        assert.ok(typeof paneId === 'string');
        assert.ok(paneId.startsWith('%'));
        await tmux.killPane(paneId);
      });

      it('accepts cwd option', async function acceptsCwd() {
        const id = await tmux.split(SESSION, { cwd: '/tmp' });
        assert.ok(typeof id === 'string');
        await tmux.killPane(id);
      });

      it('accepts vertical option', async function acceptsVertical() {
        const id = await tmux.split(SESSION, { vertical: true });
        assert.ok(typeof id === 'string');
        await tmux.killPane(id);
      });
    });

    describe('#panes', function panes() {
      it('lists panes in a session with metadata', async function listsPanes() {
        const result = await tmux.panes(SESSION);
        assert.ok(Array.isArray(result));
        assert.ok(result.length >= 1);
        assert.ok(Object.hasOwn(result[0], 'id'));
        assert.ok(Object.hasOwn(result[0], 'pid'));
        assert.ok(Object.hasOwn(result[0], 'active'));
      });
    });

    describe('#send', function send() {
      it('sends keys to a pane and output is capturable', async function sendsKeys() {
        const id = await tmux.split(SESSION);
        await tmux.send(id, 'echo LORELI_SEND_MARKER');
        await new Promise(function wait(r) { setTimeout(r, 500); });
        const output = await tmux.capture(id);
        assert.ok(output.includes('LORELI_SEND_MARKER'));
        await tmux.killPane(id);
      });

      it('delivers Enter as a separate event from text for TUI compatibility', async function separateEnter() {
        // TUI apps (Claude Code, Cursor Agent) run in raw TTY mode and
        // process keystrokes via an async event loop. When tmux send-keys
        // delivers text + Enter in a single call, both arrive in one PTY
        // read buffer. The TUI's event loop can process them in a single
        // tick, causing Enter to be consumed by the text rendering pipeline
        // instead of triggering "submit". Splitting into two send-keys
        // calls with a delay guarantees Enter arrives in a separate
        // stdin data event — the condition TUI frameworks need.
        const script = [
          'node -e "',
          'process.stdin.setRawMode(true);',
          'process.stdin.resume();',
          'let chunks = 0;',
          'let buf = String();',
          'process.stdin.on(String.fromCharCode(100,97,116,97), function onData(d) {',
          '  chunks++;',
          '  buf += d.toString();',
          '  if (buf.includes(String.fromCharCode(13)) || buf.includes(String.fromCharCode(10))) {',
          '    const text = buf.replace(/[\\r\\n]/g, String());',
          '    process.stdout.write(String.fromCharCode(10) + String(chunks) + String.fromCharCode(58) + text + String.fromCharCode(10));',
          '    process.exit(0);',
          '  }',
          '});',
          '"'
        ].join('');

        const id = await tmux.window(SESSION, { command: script });
        await tmux.set(id, 'remain-on-exit', 'on');
        await new Promise(function wait(r) { setTimeout(r, 500); });

        await tmux.send(id, 'HELLO');
        await new Promise(function wait(r) { setTimeout(r, 1000); });

        const output = await tmux.capture(id);

        // Parse the "chunks:text" output from the raw-mode script.
        // With split send-keys calls (fix), chunks >= 2 because
        // text and Enter arrive in separate stdin data events.
        // With a single send-keys call (bug), chunks === 1.
        const match = output.match(/(\d+):HELLO/);
        assert.ok(match, `Expected chunks:HELLO in output, got: ${output}`);

        const chunks = parseInt(match[1], 10);
        assert.ok(chunks >= 2,
          `Enter must arrive in a separate stdin event (got ${chunks} chunk(s) — ` +
          'TUI apps will drop Enter when it arrives in the same read as text)');
      });
    });

    describe('#capture', function capture() {
      it('returns the pane content as a string', async function capturesOutput() {
        const id = await tmux.split(SESSION);
        const output = await tmux.capture(id);
        assert.equal(typeof output, 'string');
        await tmux.killPane(id);
      });
    });

    describe('#alive', function alive() {
      it('returns true for an active pane', async function activePane() {
        const id = await tmux.split(SESSION);
        const result = await tmux.alive(id);
        assert.equal(result, true);
        await tmux.killPane(id);
      });

      it('returns false for a killed pane', async function killedPane() {
        const id = await tmux.split(SESSION);
        await tmux.killPane(id);
        const result = await tmux.alive(id);
        assert.equal(result, false);
      });
    });

    describe('#killPane', function killPaneTest() {
      it('kills a specific pane', async function killsPane() {
        const id = await tmux.split(SESSION);
        await tmux.killPane(id);
        const result = await tmux.alive(id);
        assert.equal(result, false);
      });
    });

    describe('#set', function set() {
      it('sets a pane option without error', async function setsOption() {
        const id = await tmux.split(SESSION);
        await tmux.set(id, 'remain-on-exit', 'on');
        // If it didn't throw, the option was accepted
        assert.ok(true);
        await tmux.killPane(id);
      });
    });
  });

  // ── Window management ───────────────────────────────────
  //
  // This is the pattern backends actually use. Claude and Codex both
  // create windows with `tmux.window(session, { command: script })`
  // rather than split + send-keys. These tests were entirely missing,
  // which is why orchestrator tests were failing on window-related bugs.

  describe('window management', function windowManagement() {
    beforeEach(async function setup() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
      await tmux.create(SESSION);
    });

    afterEach(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    describe('#window', function windowSuite() {
      it('creates a new window and returns a pane ID', async function createsWindow() {
        const paneId = await tmux.window(SESSION);
        assert.ok(typeof paneId === 'string');
        assert.ok(paneId.startsWith('%'));
      });

      it('accepts cwd option', async function acceptsCwd() {
        const paneId = await tmux.window(SESSION, { cwd: '/tmp', command: '/bin/sh' });
        assert.ok(paneId.startsWith('%'));

        // The new window spawns a shell that needs startup time before
        // it can accept input. Poll until pwd output appears.
        await tmux.send(paneId, 'pwd');
        const deadline = Date.now() + 5000;
        let output = '';
        while (Date.now() < deadline) {
          await new Promise(function wait(r) { setTimeout(r, 300); });
          output = await tmux.capture(paneId);
          if (output.includes('/tmp') || output.includes('/private/tmp')) break;
        }
        assert.ok(output.includes('/tmp') || output.includes('/private/tmp'),
          `Expected /tmp in output, got: ${output}`);
      });

      it('runs a command directly when opts.command is provided', async function runsCommand() {
        const paneId = await tmux.window(SESSION, {
          command: '/bin/echo LORELI_WINDOW_MARKER'
        });

        // The command exits immediately. Without remain-on-exit the pane dies.
        // Give it a moment to execute and (potentially) be destroyed.
        await new Promise(function wait(r) { setTimeout(r, 500); });

        // The pane is likely dead now — which is exactly the behavior that
        // caught the orchestrator tests off guard.
        const isAlive = await tmux.alive(paneId);
        assert.equal(isAlive, false,
          'Pane should be dead after command exits (no remain-on-exit)');
      });
    });

    describe('window with remain-on-exit (crash recovery pattern)', function remainOnExitPattern() {
      it('keeps pane alive after command exits so output can be captured', async function remainOnExit() {
        // This is exactly what CodexBackend does:
        // 1. tmux.window(session, { command: script })
        // 2. tmux.set(paneId, 'remain-on-exit', 'on')
        // 3. ...later... tmux.capture(paneId) to get output

        const paneId = await tmux.window(SESSION, {
          command: '/bin/sh -c "sleep 0.4 && echo CODEX_OUTPUT_MARKER"'
        });
        await tmux.set(paneId, 'remain-on-exit', 'on');

        // Wait for the command to finish
        await new Promise(function wait(r) { setTimeout(r, 500); });

        // Pane should still exist because remain-on-exit is set
        const output = await tmux.capture(paneId);
        assert.ok(output.includes('CODEX_OUTPUT_MARKER'),
          `Expected marker in captured output, got: ${output}`);
      });

      it('marks pane as dead but capturable after process exits', async function deadButCapturable() {
        const paneId = await tmux.window(SESSION, {
          command: '/bin/sh -c "sleep 0.2 && echo DEAD_CAPTURE_TEST"'
        });
        await tmux.set(paneId, 'remain-on-exit', 'on');

        await new Promise(function wait(r) { setTimeout(r, 800); });

        // alive() should report the pane's process is dead
        const isAlive = await tmux.alive(paneId);
        assert.equal(isAlive, false, 'Process should be dead');

        // But capture should still work
        const output = await tmux.capture(paneId);
        assert.ok(output.includes('DEAD_CAPTURE_TEST'),
          'Capture should still return output from dead pane with remain-on-exit');
      });
    });

    describe('window with launcher script (backend pattern)', function launcherPattern() {
      let tmpDir;

      beforeEach(async function createTmp() {
        tmpDir = await mkdtemp(join(tmpdir(), 'loreli-tmux-test-'));
      });

      afterEach(async function cleanupTmp() {
        await rm(tmpDir, { recursive: true, force: true });
      });

      it('executes a launcher script like claude/codex backends do', async function launcherScript() {
        // Mirrors the CliAgent.spawn() pattern: launch /bin/sh
        // directly as the window command (instant startup, no rc files),
        // set remain-on-exit, then send the actual script command.

        const script = join(tmpDir, 'launcher.sh');
        await writeFile(script, `#!/bin/sh\necho "LAUNCHER_OUTPUT"\n`, { mode: 0o755 });

        const paneId = await tmux.window(SESSION, { cwd: tmpDir, command: '/bin/sh' });
        await tmux.set(paneId, 'remain-on-exit', 'on');
        await tmux.send(paneId, `sh ${script}`);

        await new Promise(function wait(r) { setTimeout(r, 500); });

        const output = await tmux.capture(paneId);
        assert.ok(output.includes('LAUNCHER_OUTPUT'),
          `Expected launcher output, got: ${output}`);
      });

      it('exports environment variables from launcher script', async function launcherEnv() {
        // Backends export env vars (ANTHROPIC_BASE_URL, OPENAI_BASE_URL) before exec.
        // Mirrors CliAgent.spawn() pattern for remain-on-exit safety.

        const script = join(tmpDir, 'env-launcher.sh');
        await writeFile(script,
          `#!/bin/sh\nexport LORELI_TEST_VAR="env_marker_42"\necho $LORELI_TEST_VAR\n`,
          { mode: 0o755 }
        );

        const paneId = await tmux.window(SESSION, { cwd: tmpDir, command: '/bin/sh' });
        await tmux.set(paneId, 'remain-on-exit', 'on');
        await tmux.send(paneId, `sh ${script}`);

        await new Promise(function wait(r) { setTimeout(r, 500); });

        const output = await tmux.capture(paneId);
        assert.ok(output.includes('env_marker_42'),
          `Expected env marker in output, got: ${output}`);
      });
    });
  });

  // ── keys() ──────────────────────────────────────────────
  //
  // Claude's _navigate() uses keys() to send Down/Enter to TUI dialogs.
  // This was completely untested.

  describe('#keys', function keysSuite() {
    before(async function setup() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
      await tmux.create(SESSION);
    });

    after(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('sends raw key sequences without appending Enter', async function rawKeys() {
      const paneId = await tmux.split(SESSION);

      // Type characters one at a time using keys() — no Enter appended
      await tmux.keys(paneId, 'e', 'c', 'h', 'o', ' ', 'K', 'E', 'Y', 'S', '_', 'T', 'E', 'S', 'T');
      // Now manually send Enter
      await tmux.keys(paneId, 'Enter');

      await new Promise(function wait(r) { setTimeout(r, 500); });
      const output = await tmux.capture(paneId);
      assert.ok(output.includes('KEYS_TEST'),
        `Expected KEYS_TEST in output, got: ${output}`);

      await tmux.killPane(paneId);
    });
  });

  // ── command() ───────────────────────────────────────────
  //
  // Reports the current foreground process in a pane. Never tested.

  describe('#command', function commandSuite() {
    before(async function setup() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
      await tmux.create(SESSION);
    });

    after(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('returns a string for the current pane command', async function returnsCommand() {
      const paneId = await tmux.split(SESSION);
      const cmd = await tmux.command(paneId);
      assert.equal(typeof cmd, 'string');
      assert.ok(cmd.length > 0, 'Should report a shell process name');
      await tmux.killPane(paneId);
    });

    it('returns the process running in the pane', async function reportsProcess() {
      // Run a long-lived command via window so we can check what process is there
      const paneId = await tmux.window(SESSION, {
        command: '/bin/sleep 30'
      });

      await new Promise(function wait(r) { setTimeout(r, 300); });
      const cmd = await tmux.command(paneId);
      assert.ok(cmd.includes('sleep'), `Expected 'sleep' in command, got: '${cmd}'`);
      await tmux.killPane(paneId);
    });

    it('returns empty string for a dead pane', async function deadPane() {
      const paneId = await tmux.split(SESSION);
      await tmux.killPane(paneId);
      const cmd = await tmux.command(paneId);
      assert.equal(cmd, '');
    });
  });

  // ── create() with options ────────────────────────────────

  describe('create with options', function createWithOptions() {
    afterEach(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('accepts width and height options', async function dimensions() {
      await tmux.create(SESSION, { width: 200, height: 50 });
      assert.equal(await tmux.has(SESSION), true);
    });

    it('accepts a command and returns the pane ID', async function withCommand() {
      const paneId = await tmux.create(SESSION, {
        command: '/bin/sleep 30'
      });
      assert.ok(typeof paneId === 'string');
      assert.ok(paneId.startsWith('%'));
      assert.equal(await tmux.alive(paneId), true);
    });

    it('accepts cwd with command', async function cwdWithCommand() {
      const paneId = await tmux.create(SESSION, {
        cwd: '/tmp',
        command: '/bin/sleep 30'
      });
      assert.ok(paneId.startsWith('%'));
    });

    it('returns void when no command is provided', async function noCommand() {
      const result = await tmux.create(SESSION);
      assert.equal(result, undefined);
    });

    it('auto-destroys session when command-based initial window dies', async function autoDestroy() {
      // This is the key behavioral test: when the first agent IS the
      // session's initial window, tmux auto-destroys the session when
      // the process exits. No garbage default window, no orphans.
      const paneId = await tmux.create(SESSION, {
        command: '/bin/echo done'
      });

      // Wait for the process to exit and tmux to clean up
      await new Promise(function wait(r) { setTimeout(r, 1000); });

      assert.equal(await tmux.has(SESSION), false,
        'Session should be auto-destroyed after the only window dies');
    });

    it('session survives when additional windows exist after initial command exits', async function survivesWithSiblings() {
      const pane1 = await tmux.create(SESSION, {
        command: '/bin/sh -c "sleep 0.4 && echo done"'
      });

      // Add a second long-lived window before the first exits
      const pane2 = await tmux.window(SESSION, {
        command: '/bin/sleep 30'
      });

      await new Promise(function wait(r) { setTimeout(r, 1000); });

      // Session should survive — pane2 is still alive
      assert.equal(await tmux.has(SESSION), true,
        'Session should survive while other windows exist');
      assert.equal(await tmux.alive(pane2), true);
    });
  });

  // ── Session tracking and lifecycle ──────────────────────

  describe('session tracking', function sessionTracking() {
    afterEach(async function teardown() {
      // Best-effort cleanup of any sessions left behind
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
      try { await tmux.kill(`${SESSION}-2`); } catch { /* ignore */ }
      try { await tmux.kill(`${SESSION}-3`); } catch { /* ignore */ }
    });

    describe('#owned', function ownedSuite() {
      it('returns empty array for a fresh instance', function emptyOnNew() {
        const fresh = new Tmux();
        assert.deepEqual(fresh.owned(), []);
      });

      it('tracks sessions created via create()', async function tracksCreated() {
        await tmux.create(SESSION);
        assert.ok(tmux.owned().includes(SESSION));
      });

      it('removes sessions after kill()', async function removesKilled() {
        await tmux.create(SESSION);
        await tmux.kill(SESSION);
        assert.ok(!tmux.owned().includes(SESSION));
      });

      it('does not track sessions from other instances', async function isolatedInstances() {
        const other = new Tmux();
        await other.create(SESSION);
        assert.ok(!tmux.owned().includes(SESSION));
        assert.ok(other.owned().includes(SESSION));
        await other.kill(SESSION);
      });
    });

    describe('#cleanup', function cleanupSuite() {
      it('kills all sessions created by this instance', async function killsAll() {
        const t = new Tmux();
        await t.create(SESSION);
        await t.create(`${SESSION}-2`);

        assert.equal(t.owned().length, 2);

        await t.cleanup();

        assert.equal(t.owned().length, 0);
        assert.equal(await t.has(SESSION), false);
        assert.equal(await t.has(`${SESSION}-2`), false);
      });

      it('is safe to call when no sessions exist', async function emptyCleanup() {
        const t = new Tmux();
        await t.cleanup();
        assert.deepEqual(t.owned(), []);
      });

      it('swallows errors for already-dead sessions', async function swallowsErrors() {
        const t = new Tmux();
        await t.create(SESSION);

        // Kill behind the instance's back
        const other = new Tmux();
        await other.kill(SESSION);

        // cleanup should not throw
        await t.cleanup();
        assert.deepEqual(t.owned(), []);
      });
    });

    describe('#prune', function pruneSuite() {
      it('kills all sessions matching the prefix', async function killsByPrefix() {
        const t = new Tmux();
        await t.create(SESSION);
        await t.create(`${SESSION}-2`);

        const killed = await t.prune(SESSION);
        assert.ok(killed.includes(SESSION));
        assert.ok(killed.includes(`${SESSION}-2`));
        assert.equal(await t.has(SESSION), false);
        assert.equal(await t.has(`${SESSION}-2`), false);
      });

      it('does not kill sessions that do not match the prefix', async function skipsNonMatching() {
        const t = new Tmux();
        await t.create(SESSION);
        await t.create(`${SESSION}-2`);

        const killed = await t.prune('nonexistent-prefix-xyzzy');
        assert.equal(killed.length, 0);
        assert.equal(await t.has(SESSION), true);
        assert.equal(await t.has(`${SESSION}-2`), true);
      });

      it('returns an empty array when no sessions match', async function emptyResult() {
        const killed = await tmux.prune('nonexistent-prefix-xyzzy');
        assert.deepEqual(killed, []);
      });
    });
  });

  // ── Stale session detection ─────────────────────────────
  //
  // When the MCP server restarts, a tmux session from the previous run
  // may still exist with live agent panes. The new Tmux instance has
  // no record of it (owned() is empty). stale() detects this gap.

  describe('#stale', function staleSuite() {
    afterEach(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('returns true when session exists but was not created by this instance', async function detectsOrphan() {
      // Simulate a session left behind by a previous MCP server run:
      // create it with a different Tmux instance (previous process).
      const previous = new Tmux();
      await previous.create(SESSION);

      // New instance (current process) should detect the session as stale
      const fresh = new Tmux();
      const result = await fresh.stale(SESSION);
      assert.equal(result, true);
    });

    it('returns false when session was created by this instance', async function ownSessionNotStale() {
      await tmux.create(SESSION);
      const result = await tmux.stale(SESSION);
      assert.equal(result, false);
    });

    it('returns false when session does not exist', async function noSessionNotStale() {
      const result = await tmux.stale('nonexistent-session-loreli-test');
      assert.equal(result, false);
    });
  });

  describe('#reap', function reapSuite() {
    afterEach(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('destroys a stale session and returns killed pane count', async function reapsStaleSession() {
      const previous = new Tmux();
      const paneId = await previous.create(SESSION, {
        command: '/bin/sleep 30'
      });
      // Add a second agent window
      await previous.window(SESSION, { command: '/bin/sleep 30' });

      const fresh = new Tmux();
      const result = await fresh.reap(SESSION);

      assert.equal(result.killed, true);
      assert.equal(result.panes, 2);
      assert.equal(await fresh.has(SESSION), false);
    });

    it('returns killed false when session does not exist', async function noopWhenMissing() {
      const result = await tmux.reap('nonexistent-session-loreli-test');
      assert.equal(result.killed, false);
      assert.equal(result.panes, 0);
    });

    it('returns killed false when session belongs to this instance', async function skipsOwnSession() {
      await tmux.create(SESSION, { command: '/bin/sleep 30' });
      const result = await tmux.reap(SESSION);
      assert.equal(result.killed, false);
      assert.equal(await tmux.has(SESSION), true);
    });
  });

  // ── allPanes (cross-window listing) ─────────────────────

  describe('#allPanes', function allPanesSuite() {
    beforeEach(async function setup() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
      await tmux.create(SESSION);
    });

    afterEach(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('lists panes across all windows in the session', async function listsAllWindows() {
      const pane1 = await tmux.window(SESSION, { command: '/bin/sleep 30' });
      const pane2 = await tmux.window(SESSION, { command: '/bin/sleep 30' });

      const all = await tmux.allPanes(SESSION);
      const ids = all.map(function id(p) { return p.id; });

      assert.ok(ids.includes(pane1), `should include pane1 (${pane1})`);
      assert.ok(ids.includes(pane2), `should include pane2 (${pane2})`);
      // Session was created bare, so there's also a default pane
      assert.ok(all.length >= 3, `expected >= 3 panes (default + 2 windows), got ${all.length}`);
    });

    it('includes dead panes with remain-on-exit', async function includesDeadPanes() {
      const paneId = await tmux.window(SESSION, { command: '/bin/sh -c "sleep 0.4 && echo done"' });
      await tmux.set(paneId, 'remain-on-exit', 'on');
      await new Promise(function wait(r) { setTimeout(r, 500); });

      const all = await tmux.allPanes(SESSION);
      const target = all.find(function match(p) { return p.id === paneId; });

      assert.ok(target, 'should include the dead pane');
      assert.equal(target.dead, true, 'dead flag should be set');
    });

    it('returns metadata for each pane', async function returnsMetadata() {
      const paneId = await tmux.window(SESSION, { command: '/bin/sleep 30' });
      const all = await tmux.allPanes(SESSION);
      const target = all.find(function match(p) { return p.id === paneId; });

      assert.ok(target, 'should find the pane');
      assert.ok(target.id.startsWith('%'), 'id should be a pane ID');
      assert.ok(target.pid, 'should have a pid');
      assert.equal(target.dead, false, 'should not be dead');
    });
  });

  // ── Edge cases ──────────────────────────────────────────

  describe('edge cases', function edgeCases() {
    beforeEach(async function setup() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
      await tmux.create(SESSION);
    });

    afterEach(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    it('capture returns empty-ish content for a brand-new pane', async function emptyCapture() {
      const paneId = await tmux.split(SESSION);
      const output = await tmux.capture(paneId);
      // A new shell pane may have a prompt, but should not throw
      assert.equal(typeof output, 'string');
      await tmux.killPane(paneId);
    });

    it('capture returns empty string for a non-existent pane', async function captureNonExistent() {
      const output = await tmux.capture('%99999');
      assert.equal(output, '');
    });

    it('multiple windows can coexist in the same session', async function multipleWindows() {
      const pane1 = await tmux.window(SESSION, { command: '/bin/sleep 30' });
      const pane2 = await tmux.window(SESSION, { command: '/bin/sleep 30' });
      const pane3 = await tmux.window(SESSION, { command: '/bin/sleep 30' });

      assert.notEqual(pane1, pane2);
      assert.notEqual(pane2, pane3);

      assert.equal(await tmux.alive(pane1), true);
      assert.equal(await tmux.alive(pane2), true);
      assert.equal(await tmux.alive(pane3), true);

      await tmux.killPane(pane1);
      await tmux.killPane(pane2);
      await tmux.killPane(pane3);
    });

    it('killing one window does not affect others', async function isolatedKill() {
      const pane1 = await tmux.window(SESSION, { command: '/bin/sleep 30' });
      const pane2 = await tmux.window(SESSION, { command: '/bin/sleep 30' });

      await tmux.killPane(pane1);

      assert.equal(await tmux.alive(pane1), false);
      assert.equal(await tmux.alive(pane2), true);

      await tmux.killPane(pane2);
    });

    it('set remain-on-exit BEFORE command exits preserves the pane', async function setBeforeExit() {
      // This is the critical order for CodexBackend:
      // window() → set(remain-on-exit) → command exits → capture()
      // If set() comes after exit, the pane is already gone.

      const paneId = await tmux.window(SESSION, {
        command: '/bin/sh -c "sleep 1 && echo DELAYED_MARKER"'
      });
      // Set remain-on-exit immediately — before the process has time to finish
      await tmux.set(paneId, 'remain-on-exit', 'on');

      // Wait for the process to finish
      await new Promise(function wait(r) { setTimeout(r, 2000); });

      const output = await tmux.capture(paneId);
      assert.ok(output.includes('DELAYED_MARKER'),
        `Expected DELAYED_MARKER in output, got: ${output}`);
    });
  });
});
