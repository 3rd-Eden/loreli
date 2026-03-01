/**
 * Backend dialog detection and soft degradation tests.
 *
 * Each backend exposes a static diagnose(output) method that
 * recognizes its CLI's known blocking patterns via regex.
 * BackendRegistry.diagnose() delegates to the correct backend.
 * BackendRegistry.recordWarning() tracks transient issues without
 * immediately blacklisting a backend.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BackendRegistry } from '../src/index.js';

describe('Backend diagnose()', function backendDiagnose() {
  describe('CodexBackend.diagnose()', function codexDiagnose() {
    it('detects update-available dialog as option_dialog', async function updateDialog() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const output = [
        '  ✨ Update available! 0.104.0 -> 0.105.0',
        '',
        '  Release notes: https://github.com/openai/codex/releases/latest',
        '',
        '› 1. Update now (runs `brew upgrade --cask codex`)',
        '  2. Skip',
        '  3. Skip until next version',
        '',
        '  Press enter to continue'
      ].join('\n');

      const result = CodexBackend.diagnose(output);
      assert.ok(result, 'should return a diagnosis');
      assert.equal(result.category, 'option_dialog');
      assert.ok(result.reasoning, 'should include reasoning');
    });

    it('detects "press enter to continue" as option_dialog', async function pressEnter() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const output = 'Some informational message\n\n  Press enter to continue\n';
      const result = CodexBackend.diagnose(output);
      assert.ok(result);
      assert.equal(result.category, 'option_dialog');
    });

    it('returns null for normal working output', async function normalOutput() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const result = CodexBackend.diagnose('Working on the task...\nReading files...');
      assert.equal(result, null);
    });

    it('returns null for empty output', async function emptyOutput() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      assert.equal(CodexBackend.diagnose(''), null);
      assert.equal(CodexBackend.diagnose(null), null);
    });

    it('returns null for welcome banner without dialog', async function bannerOnly() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const output = [
        '╭────────────────────────────────────────────────────╮',
        '│ >_ OpenAI Codex (v0.105.0)                         │',
        '│                                                    │',
        '│ model:     gpt-5.1-codex medium   /model to change │',
        '╰────────────────────────────────────────────────────╯'
      ].join('\n');
      assert.equal(CodexBackend.diagnose(output), null);
    });

    it('existing patterns carry remedy: Enter', async function existingRemedy() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const output = 'Some informational message\n\n  Press enter to continue\n';
      const result = CodexBackend.diagnose(output);
      assert.deepEqual(result.remedy, ['Enter']);
    });

    it('detects model upgrade dialog with Down+Enter remedy', async function modelUpgrade() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const output = [
        '  Codex just got an upgrade. Introducing gpt-5.3-codex.',
        '',
        '  Choose how you\'d like Codex to proceed.',
        '',
        '› 1. Try new model',
        '  2. Use existing model',
        '',
        '  Use ↑/↓ to move, press enter to confirm'
      ].join('\n');

      const result = CodexBackend.diagnose(output);
      assert.ok(result, 'should detect the model upgrade dialog');
      assert.equal(result.category, 'option_dialog');
      assert.deepEqual(result.remedy, ['Down', 'Enter']);
    });

    it('detects invalid model name as fatal', async function invalidModel() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const output = [
        '■ {"error":{"message":"{\'error\': \'/responses: Invalid model name passed in',
        'model=gpt-5.3-codex. Call `/v1/models` to view available models for your',
        'key.\'}","type":"None","param":"None","code":"400"}}'
      ].join('\n');

      const result = CodexBackend.diagnose(output);
      assert.ok(result, 'should detect invalid model name');
      assert.equal(result.category, 'fatal');
    });
  });

  describe('ClaudeBackend.diagnose()', function claudeDiagnose() {
    it('detects bypass-permissions dialog as option_dialog', async function bypassDialog() {
      const { ClaudeBackend } = await import('../src/backends/claude.js');
      const output = [
        'Bypass Permissions Mode',
        '',
        'Do you want to proceed?',
        '  Yes, I accept',
        '  No, exit'
      ].join('\n');
      const result = ClaudeBackend.diagnose(output);
      assert.ok(result);
      assert.equal(result.category, 'option_dialog');
    });

    it('carries remedy in diagnosis result', async function remedyField() {
      const { ClaudeBackend } = await import('../src/backends/claude.js');
      const output = 'Do you want to proceed?\n  Yes, I accept\n  No, exit';
      const result = ClaudeBackend.diagnose(output);
      assert.ok(result.remedy, 'should include remedy');
      assert.ok(Array.isArray(result.remedy), 'remedy should be an array of tmux keys');
    });

    it('returns null for normal Claude output', async function normalOutput() {
      const { ClaudeBackend } = await import('../src/backends/claude.js');
      const result = ClaudeBackend.diagnose('╭ Claude Code\n│ Working on your task...');
      assert.equal(result, null);
    });

    it('returns null for empty output', async function emptyOutput() {
      const { ClaudeBackend } = await import('../src/backends/claude.js');
      assert.equal(ClaudeBackend.diagnose(''), null);
      assert.equal(ClaudeBackend.diagnose(null), null);
    });
  });

  describe('CursorBackend.diagnose()', function cursorDiagnose() {
    it('returns null for any output (no known blocking dialogs)', async function noDialogs() {
      const { CursorBackend } = await import('../src/backends/cursor.js');
      assert.equal(CursorBackend.diagnose('Cursor Agent v2026\nWorking...'), null);
    });

    it('returns null for empty output', async function emptyOutput() {
      const { CursorBackend } = await import('../src/backends/cursor.js');
      assert.equal(CursorBackend.diagnose(''), null);
      assert.equal(CursorBackend.diagnose(null), null);
    });
  });

  describe('BackendRegistry.diagnose()', function registryDiagnose() {
    it('delegates to the correct backend and returns its result', async function delegates() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const reg = new BackendRegistry();
      reg.backends.set('codex', { cls: CodexBackend, provider: 'openai' });

      const output = '  ✨ Update available! 0.104.0 -> 0.105.0\n  Press enter to continue';
      const result = reg.diagnose('codex', output);
      assert.ok(result);
      assert.equal(result.category, 'option_dialog');
    });

    it('returns null for unknown backend', function unknownBackend() {
      const reg = new BackendRegistry();
      assert.equal(reg.diagnose('mystery', 'some output'), null);
    });

    it('returns null when backend has no diagnose method', function noDiagnose() {
      const reg = new BackendRegistry();
      reg.backends.set('custom', { cls: class {}, provider: 'test' });
      assert.equal(reg.diagnose('custom', 'some output'), null);
    });

    it('returns null when backend has no cls', function noCls() {
      const reg = new BackendRegistry();
      reg.backends.set('bare', { cls: null, provider: 'test' });
      assert.equal(reg.diagnose('bare', 'some output'), null);
    });
  });
});

describe('BackendRegistry warning tracking', function warningTracking() {
  it('does not degrade after a single warning', function singleWarning() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    assert.equal(reg.degraded('codex'), false);
  });

  it('does not degrade after two warnings', function twoWarnings() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    reg.recordWarning('codex');
    assert.equal(reg.degraded('codex'), false);
  });

  it('promotes to degraded after 3 warnings within window', function promotesAfterThree() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    reg.recordWarning('codex');
    reg.recordWarning('codex');
    assert.equal(reg.degraded('codex'), true,
      'three warnings should promote to degraded');
  });

  it('clearFailures also clears warnings', function clearBoth() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    reg.recordWarning('codex');
    reg.clearFailures('codex');
    reg.recordWarning('codex');
    assert.equal(reg.degraded('codex'), false,
      'clearing should reset warning counter');
  });

  it('warnings and failures are independent counters', function independent() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    assert.equal(reg._failures.get('codex')?.count ?? 0, 0,
      'warnings should not increment failure count');
  });
});
