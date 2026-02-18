/**
 * BackendRegistry health tracking tests.
 *
 * Verifies that the registry detects degraded backends (repeated rapid
 * failures) and provides fallback resolution via cursor-agent.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { BackendRegistry } from '../src/backends/index.js';

describe('BackendRegistry', function registryHealthSuite() {
  let reg;

  beforeEach(function setup() {
    reg = new BackendRegistry();
  });

  describe('#recordFailure()', function recordSuite() {
    it('increments failure count for a backend', function increments() {
      reg.recordFailure('codex');
      reg.recordFailure('codex');

      const entry = reg._failures.get('codex');
      assert.equal(entry.count, 2);
    });

    it('tracks independent backends separately', function separate() {
      reg.recordFailure('codex');
      reg.recordFailure('claude');
      reg.recordFailure('codex');

      assert.equal(reg._failures.get('codex').count, 2);
      assert.equal(reg._failures.get('claude').count, 1);
    });

    it('records timestamps on first and last failure', function timestamps() {
      const before = Date.now();
      reg.recordFailure('codex');
      const after = Date.now();

      const entry = reg._failures.get('codex');
      assert.ok(entry.first >= before && entry.first <= after);
      assert.ok(entry.last >= before && entry.last <= after);
    });
  });

  describe('#degraded()', function degradedSuite() {
    it('returns false when no failures recorded', function noFailures() {
      assert.equal(reg.degraded('codex'), false);
    });

    it('returns false after a single failure', function oneFailure() {
      reg.recordFailure('codex');
      assert.equal(reg.degraded('codex'), false,
        'one failure is not enough to mark degraded');
    });

    it('returns true after threshold failures', function atThreshold() {
      reg.recordFailure('codex');
      reg.recordFailure('codex');
      assert.equal(reg.degraded('codex'), true);
    });

    it('returns false when failures are outside the time window', function staleFailures() {
      reg.recordFailure('codex');
      reg.recordFailure('codex');

      // Backdate the last failure beyond the degradation window
      const entry = reg._failures.get('codex');
      entry.last = Date.now() - 31 * 60 * 1000;

      assert.equal(reg.degraded('codex'), false,
        'old failures should not count as degradation');
    });
  });

  describe('#clearFailures()', function clearSuite() {
    it('resets failure count for a backend', function clears() {
      reg.recordFailure('codex');
      reg.recordFailure('codex');
      assert.equal(reg.degraded('codex'), true);

      reg.clearFailures('codex');
      assert.equal(reg.degraded('codex'), false);
    });
  });

  describe('#forProvider() with degradation fallback', function fallbackSuite() {
    beforeEach(function setupBackends() {
      reg.discovered.set('codex', { name: 'codex', provider: 'openai', type: 'one-shot', binary: 'codex' });
      reg.discovered.set('cursor', { name: 'cursor', provider: 'multi', type: 'interactive', binary: 'cursor-agent' });
      reg.backends.set('codex', { cls: null, provider: 'openai', type: 'one-shot' });
      reg.backends.set('cursor', { cls: null, provider: 'multi', type: 'interactive' });
    });

    it('returns native backend when healthy', function healthyNative() {
      assert.equal(reg.forProvider('openai'), 'codex');
    });

    it('falls back to cursor when native backend is degraded', function degradedFallback() {
      reg.recordFailure('codex');
      reg.recordFailure('codex');

      assert.equal(reg.forProvider('openai'), 'cursor',
        'should fall back to cursor-agent when codex is degraded');
    });

    it('returns native backend when degraded but no cursor available', function noCursor() {
      reg.discovered.delete('cursor');
      reg.backends.delete('cursor');

      reg.recordFailure('codex');
      reg.recordFailure('codex');

      assert.equal(reg.forProvider('openai'), 'codex',
        'should still return codex when no fallback exists');
    });

    it('falls back for anthropic when claude is degraded', function claudeDegraded() {
      reg.discovered.set('claude', { name: 'claude', provider: 'anthropic', type: 'interactive', binary: 'claude' });
      reg.backends.set('claude', { cls: null, provider: 'anthropic', type: 'interactive' });

      reg.recordFailure('claude');
      reg.recordFailure('claude');

      assert.equal(reg.forProvider('anthropic'), 'cursor',
        'should fall back to cursor-agent when claude is degraded');
    });

    it('does not affect cursor-* virtual providers', function virtualUnaffected() {
      reg.recordFailure('codex');
      reg.recordFailure('codex');

      assert.equal(reg.forProvider('cursor-openai'), 'cursor',
        'virtual cursor providers always route to cursor backend');
    });
  });
});
