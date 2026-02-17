/**
 * BackendRegistry.preferInteractive() tests.
 *
 * Verifies that the interactive backend preference selects the right
 * backend for reviewer scaling — prioritizing long-lived interactive
 * backends over one-shot backends.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { BackendRegistry } from '../src/backends/index.js';

describe('BackendRegistry', function registrySuite() {
  describe('#preferInteractive()', function preferSuite() {
    let reg;

    beforeEach(function setup() {
      reg = new BackendRegistry();
    });

    it('returns exact-provider interactive backend when available', function exactMatch() {
      reg.discovered.set('claude', { name: 'claude', provider: 'anthropic', type: 'interactive', binary: 'claude' });
      reg.discovered.set('codex', { name: 'codex', provider: 'openai', type: 'one-shot', binary: 'codex' });

      assert.equal(reg.preferInteractive('anthropic'), 'claude');
    });

    it('falls back to multi-provider interactive backend', function multiProvider() {
      reg.discovered.set('codex', { name: 'codex', provider: 'openai', type: 'one-shot', binary: 'codex' });
      reg.discovered.set('cursor', { name: 'cursor', provider: 'multi', type: 'interactive', binary: 'cursor-agent' });

      // No interactive backend for 'anthropic' directly, but cursor serves any provider
      assert.equal(reg.preferInteractive('anthropic'), 'cursor');
    });

    it('falls back to forProvider when no interactive backend exists', function noInteractive() {
      reg.discovered.set('codex', { name: 'codex', provider: 'openai', type: 'one-shot', binary: 'codex' });
      reg.backends.set('codex', { cls: null, provider: 'openai', type: 'one-shot' });

      // Only one-shot available — should fall back to regular resolution
      assert.equal(reg.preferInteractive('openai'), 'codex');
    });

    it('prefers exact provider match over multi-provider', function exactOverMulti() {
      reg.discovered.set('claude', { name: 'claude', provider: 'anthropic', type: 'interactive', binary: 'claude' });
      reg.discovered.set('cursor', { name: 'cursor', provider: 'multi', type: 'interactive', binary: 'cursor-agent' });

      assert.equal(reg.preferInteractive('anthropic'), 'claude', 'exact match wins');
    });

    it('selects multi-provider for openai when no native interactive exists', function multiForOpenai() {
      reg.discovered.set('codex', { name: 'codex', provider: 'openai', type: 'one-shot', binary: 'codex' });
      reg.discovered.set('cursor', { name: 'cursor', provider: 'multi', type: 'interactive', binary: 'cursor-agent' });

      assert.equal(reg.preferInteractive('openai'), 'cursor',
        'cursor is interactive + multi, better than one-shot codex');
    });

    it('skips one-shot backends when interactive is available', function skipsOneShot() {
      reg.discovered.set('codex', { name: 'codex', provider: 'openai', type: 'one-shot', binary: 'codex' });
      reg.discovered.set('codex-mcp', { name: 'codex-mcp', provider: 'openai', type: 'interactive', binary: 'codex' });

      assert.equal(reg.preferInteractive('openai'), 'codex-mcp');
    });
  });
});
