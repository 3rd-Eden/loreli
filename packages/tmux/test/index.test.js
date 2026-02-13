import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Tmux } from '../src/index.js';

/**
 * Integration tests for the Tmux class.
 * These tests require tmux to be installed on the system.
 */

const SESSION = `loreli-test-${process.pid}`;

describe('loreli/tmux', function loreliTmux() {
  describe('.available', function available() {
    it('returns a boolean indicating tmux is on PATH', function checksPath() {
      const result = Tmux.available();
      assert.equal(typeof result, 'boolean');
    });
  });

  describe('constructor', function constructor() {
    it('creates an instance when tmux is installed', function createsInstance() {
      const tmux = new Tmux();
      assert.ok(tmux instanceof Tmux);
    });
  });

  describe('session lifecycle', function sessionLifecycle() {
    let tmux;

    before(function setup(t) {
      if (!Tmux.available()) {
        t.skip('tmux not available');
        return;
      }
      tmux = new Tmux();
    });

    afterEach(async function cleanup() {
      // Attempt to clean up the test session after each test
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
          { message: /already exists|duplicate/ }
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
          (err) => err instanceof Error
        );
      });
    });

    describe('#list', function list() {
      it('returns an array of session names', async function listsSessions() {
        await tmux.create(SESSION);
        const sessions = await tmux.list();
        assert.ok(Array.isArray(sessions));
        assert.ok(sessions.includes(SESSION));
      });

      it('returns empty array when no sessions exist', async function emptyList() {
        // Kill all test sessions to ensure a clean state
        try { await tmux.kill(SESSION); } catch { /* ignore */ }
        const sessions = await tmux.list();
        assert.ok(Array.isArray(sessions));
        // Our test session should not appear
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
  });

  describe('pane management', function paneManagement() {
    let tmux;
    let paneId;

    before(async function setup(t) {
      if (!Tmux.available()) {
        t.skip('tmux not available');
        return;
      }
      tmux = new Tmux();
      await tmux.create(SESSION);
    });

    after(async function teardown() {
      try { await tmux.kill(SESSION); } catch { /* ignore */ }
    });

    describe('#split', function split() {
      it('creates a new pane and returns a pane ID', async function createsPane() {
        paneId = await tmux.split(SESSION);
        assert.ok(typeof paneId === 'string');
        assert.ok(paneId.startsWith('%'));
      });

      it('accepts cwd option', async function acceptsCwd() {
        const id = await tmux.split(SESSION, { cwd: '/tmp' });
        assert.ok(typeof id === 'string');
        // Cleanup
        await tmux.killPane(id);
      });

      it('accepts vertical option', async function acceptsVertical() {
        const id = await tmux.split(SESSION, { vertical: true });
        assert.ok(typeof id === 'string');
        await tmux.killPane(id);
      });
    });

    describe('#panes', function panes() {
      it('lists panes in a session', async function listsPanes() {
        const result = await tmux.panes(SESSION);
        assert.ok(Array.isArray(result));
        assert.ok(result.length >= 1);
        assert.ok(Object.hasOwn(result[0], 'id'));
      });
    });

    describe('#send', function send() {
      it('sends keys to a pane', async function sendsKeys() {
        const id = await tmux.split(SESSION);
        // Send a simple echo command
        await tmux.send(id, 'echo LORELI_TEST_MARKER');
        // Give it a moment to execute
        await new Promise(function wait(r) { setTimeout(r, 300); });
        const output = await tmux.capture(id);
        assert.ok(output.includes('LORELI_TEST_MARKER'));
        await tmux.killPane(id);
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
    });

    describe('#killPane', function killPaneTest() {
      it('kills a specific pane', async function killsPane() {
        const id = await tmux.split(SESSION);
        await tmux.killPane(id);
        // Pane should no longer be alive
        const result = await tmux.alive(id);
        assert.equal(result, false);
      });
    });

    describe('#set', function set() {
      it('sets a pane option', async function setsOption() {
        const id = await tmux.split(SESSION);
        // remain-on-exit is the critical option for one-shot backends
        await tmux.set(id, 'remain-on-exit', 'on');
        // No assertion on the value -- if it doesn't throw, it worked
        assert.ok(true);
        await tmux.killPane(id);
      });
    });
  });
});
