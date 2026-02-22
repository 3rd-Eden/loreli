import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../src/schema.js';

describe('config', function config() {
  describe('#validate (duration fields)', function validateDurations() {
    it('normalizes string durations in timeouts to milliseconds', function timeoutStrings() {
      const out = validate({ timeouts: { stall: '5m', shutdown: '30s', poll: '1s' } });
      assert.equal(out.timeouts.stall, 300000);
      assert.equal(out.timeouts.shutdown, 30000);
      assert.equal(out.timeouts.poll, 1000);
    });

    it('still accepts raw number durations in timeouts', function timeoutNumbers() {
      const out = validate({ timeouts: { stall: 600000, shutdown: 60000, poll: 2000 } });
      assert.equal(out.timeouts.stall, 600000);
      assert.equal(out.timeouts.shutdown, 60000);
      assert.equal(out.timeouts.poll, 2000);
    });

    it('accepts boolean timeouts.nudge', function timeoutNudge() {
      const out = validate({ timeouts: { nudge: false } });
      assert.equal(out.timeouts.nudge, false);
    });

    it('normalizes string duration in watch.interval', function watchInterval() {
      const out = validate({ watch: { interval: '2m' } });
      assert.equal(out.watch.interval, 120000);
    });

    it('normalizes hitl.timeout string', function hitlTimeout() {
      const out = validate({ hitl: { timeout: '3d' } });
      assert.equal(out.hitl.timeout, 259200000);
    });

    it('preserves hitl.timeout null (disabled)', function hitlNull() {
      const out = validate({ hitl: { timeout: null } });
      assert.equal(out.hitl.timeout, null);
    });

    it('strips invalid duration strings', function invalidStrings() {
      const out = validate({ timeouts: { stall: 'garbage' } });
      assert.equal(out.timeouts.stall, undefined);
    });

    it('strips empty string durations', function emptyStrings() {
      const out = validate({ timeouts: { stall: '' } });
      assert.equal(out.timeouts.stall, undefined);
    });

    it('ignores non-string non-number types', function badTypes() {
      const out = validate({ timeouts: { stall: true, shutdown: {}, poll: null } });
      assert.equal(out.timeouts.stall, undefined);
      assert.equal(out.timeouts.shutdown, undefined);
      assert.equal(out.timeouts.poll, undefined);
    });

    it('maps legacy merge.gate to merge.hitl for backward compat', function gateCompat() {
      const out = validate({ merge: { gate: 'human' } });
      assert.equal(out.merge.hitl, true, 'gate: human maps to hitl: true');
    });

    it('accepts merge.hitl boolean directly', function hitlBoolean() {
      const out = validate({ merge: { hitl: true } });
      assert.equal(out.merge.hitl, true);
    });
  });
});
