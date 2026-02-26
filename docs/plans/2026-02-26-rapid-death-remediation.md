# Rapid-Death Remediation Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Enable the rapid-death handler to remediate recoverable agent states (option dialogs, input prompts) instead of only detecting fatal ones, with backend-specific regex fallback when LLM classification fails.

**Architecture:** Each backend gains a static `diagnose(output)` method that recognizes its CLI's known blocking patterns via regex. The `BackendRegistry` delegates to the correct backend. The orchestrator's rapid-death handler gains remediation branches for `option_dialog` and `waiting_for_input`, with backend-level regex fallback when classify() fails. Soft degradation via `recordWarning()` tracks transient issues without immediately blacklisting a backend.

**Tech Stack:** Node.js, node:test, loreli/tmux, loreli/classify

---

### Task 1: Backend-level dialog detection

**Files:**
- Modify: `packages/agent/src/backends/codex.js` — add static `diagnose()`
- Modify: `packages/agent/src/backends/claude.js` — add static `diagnose()`
- Modify: `packages/agent/src/backends/cursor.js` — add static `diagnose()`
- Modify: `packages/agent/src/backends/index.js` — add `diagnose()` and `recordWarning()`
- Test: `packages/agent/test/diagnose.test.js`

**Step 1: Write failing tests for backend diagnose()**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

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
      assert.equal(result.category, 'option_dialog');
    });

    it('returns null for normal working output', async function normalOutput() {
      const { CodexBackend } = await import('../src/backends/codex.js');
      const result = CodexBackend.diagnose('Working on the task...\nReading files...');
      assert.equal(result, null);
    });
  });

  describe('ClaudeBackend.diagnose()', function claudeDiagnose() {
    it('detects bypass-permissions dialog as option_dialog', async function bypassDialog() {
      const { ClaudeBackend } = await import('../src/backends/claude.js');
      const output = 'Do you want to proceed?\n  Yes, I accept\n  No, exit';
      const result = ClaudeBackend.diagnose(output);
      assert.equal(result.category, 'option_dialog');
    });

    it('returns null for normal output', async function normalOutput() {
      const { ClaudeBackend } = await import('../src/backends/claude.js');
      const result = ClaudeBackend.diagnose('Claude Code\n> Working...');
      assert.equal(result, null);
    });
  });

  describe('CursorBackend.diagnose()', function cursorDiagnose() {
    it('returns null (no known blocking dialogs)', async function noDialogs() {
      const { CursorBackend } = await import('../src/backends/cursor.js');
      const result = CursorBackend.diagnose('Cursor Agent v2026\nWorking...');
      assert.equal(result, null);
    });
  });

  describe('BackendRegistry.diagnose()', function registryDiagnose() {
    it('delegates to the correct backend', async function delegates() {
      // tested via integration with codex diagnose
    });

    it('returns null for unknown backend', async function unknownBackend() {
      // tested
    });
  });
});
```

**Step 2: Run tests, verify they fail** (diagnose not implemented yet)

**Step 3: Implement static diagnose() on each backend**

Codex patterns: "Update available", "Press enter to continue", selection dialogs
Claude patterns: "Yes, I accept" bypass-permissions dialog
Cursor: returns null (no known blocking patterns)

**Step 4: Implement BackendRegistry.diagnose() and recordWarning()**

**Step 5: Run tests, verify green**

**Step 6: Commit**

```bash
git add packages/agent/
git commit -m "feat(agent): add backend-level dialog detection via static diagnose()"
```

---

### Task 2: Soft degradation tracking

**Files:**
- Modify: `packages/agent/src/backends/index.js` — add `recordWarning()` + `warned()`
- Test: `packages/agent/test/diagnose.test.js` — add warning tracking tests

**Step 1: Write failing tests for recordWarning()**

```js
describe('BackendRegistry warning tracking', function warningTracking() {
  it('does not degrade after a single warning', function singleWarning() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    assert.equal(reg.degraded('codex'), false);
  });

  it('promotes to failure after 3 warnings within window', function promotesAfterThree() {
    const reg = new BackendRegistry();
    reg.recordWarning('codex');
    reg.recordWarning('codex');
    reg.recordWarning('codex');
    assert.equal(reg.degraded('codex'), true);
  });
});
```

**Step 2: Run, verify fail**

**Step 3: Implement recordWarning() — accumulates, promotes to recordFailure() at threshold**

**Step 4: Run, verify green**

**Step 5: Commit**

```bash
git commit -m "feat(agent): add soft degradation via recordWarning()"
```

---

### Task 3: Rapid-death remediation in orchestrator

**Files:**
- Modify: `packages/orchestrator/src/index.js` — rapid-death handler
- Test: `packages/orchestrator/test/rapid-death.test.js` — new test cases

**Step 1: Write failing tests**

```js
it('sends Enter when rapid-death classifies option_dialog', async function remediatesOptionDialog() {
  // Agent alive, capture returns dialog output, classify returns option_dialog
  // Assert: tmux.keys called with Enter, recordWarning (not recordFailure)
});

it('falls back to backend diagnose() when classify fails', async function fallbackDiagnose() {
  // Agent alive, capture returns codex update dialog, classify throws
  // Backend.diagnose() returns option_dialog
  // Assert: Enter sent, warning recorded
});

it('does not degrade backend when dialog is successfully remediated', async function noDegrade() {
  // Assert: degraded() returns false after single remediation
});
```

**Step 2: Run, verify fail**

**Step 3: Implement remediation paths in rapid-death setTimeout callback**

After the existing classify block, before the `!alive` check:
1. If `category === 'option_dialog'`: send Enter via tmux, recordWarning, emit, return
2. If `category === 'waiting_for_input'`: send continuation, recordWarning, emit, return
3. If classify failed AND output exists: try `registry.diagnose(backend, output)`, apply same logic

**Step 4: Run, verify green**

**Step 5: Commit**

```bash
git commit -m "feat(orchestrator): remediate option_dialog and waiting_for_input during rapid-death"
```

---

### Task 4: Documentation

**Files:**
- Modify: `packages/agent/README.md`
- Modify: `packages/orchestrator/README.md`

Update error handling / lifecycle sections to document:
- Backend `diagnose()` contract
- `recordWarning()` vs `recordFailure()` semantics
- Rapid-death remediation flow

---
