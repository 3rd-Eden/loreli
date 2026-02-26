import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCursor, tiers, validate } from '../src/discover.js';

const dir = join(fileURLToPath(import.meta.url), '..');

describe('loreli/agent/discover', function loreliAgentDiscover() {
  describe('#parseCursor()', function parseCursorTests() {
    let fixture;

    it('loads fixture', async function loadFixture() {
      fixture = await readFile(join(dir, 'fixtures', 'cursor-models.txt'), 'utf8');
      assert.ok(fixture.length > 0);
    });

    it('parses supported provider models from cursor-agent output', function parsesModels() {
      const models = parseCursor(fixture);
      assert.ok(models.length > 0, 'should find at least one model');

      const ids = models.map(function id(m) { return m.id; });
      assert.ok(ids.includes('gpt-5.3-codex'), 'should find gpt-5.3-codex');
      assert.ok(ids.includes('opus-4.6-thinking'), 'should find opus-4.6-thinking');
      assert.ok(ids.includes('sonnet-4.5'), 'should find sonnet-4.5');
    });

    it('skips unsupported providers (gemini, grok, composer, auto)', function skipsUnsupported() {
      const models = parseCursor(fixture);
      const ids = models.map(function id(m) { return m.id; });

      assert.ok(!ids.includes('auto'), 'should not include auto');
      assert.ok(!ids.includes('composer-1.5'), 'should not include composer');
      assert.ok(!ids.includes('gemini-2.5-pro'), 'should not include gemini');
      assert.ok(!ids.includes('grok-3'), 'should not include grok');
    });

    it('detects openai provider from gpt/o3/o4 prefixes', function detectsOpenai() {
      const models = parseCursor(fixture);
      const openai = models.filter(function isOpenai(m) { return m.provider === 'openai'; });

      assert.ok(openai.length > 0);
      for (const m of openai) {
        assert.ok(/^(gpt-|o[34])/.test(m.id), `${m.id} should match openai pattern`);
      }
    });

    it('detects anthropic provider from opus/sonnet/haiku prefixes', function detectsAnthropic() {
      const models = parseCursor(fixture);
      const anthropic = models.filter(function isAnthropic(m) { return m.provider === 'anthropic'; });

      assert.ok(anthropic.length > 0);
      for (const m of anthropic) {
        assert.ok(/^(opus-|sonnet-|haiku-)/.test(m.id), `${m.id} should match anthropic pattern`);
      }
    });

    it('preserves default and current markers', function preservesMarkers() {
      const models = parseCursor(fixture);

      const defaultModel = models.find(function isDefault(m) { return m.marker === 'default'; });
      assert.ok(defaultModel, 'should find a default model');
      assert.equal(defaultModel.id, 'opus-4.6-thinking');

      const currentModel = models.find(function isCurrent(m) { return m.marker === 'current'; });
      assert.ok(currentModel, 'should find a current model');
      assert.equal(currentModel.id, 'sonnet-4.5-thinking');
    });

    it('returns empty array for empty input', function emptyInput() {
      assert.deepEqual(parseCursor(''), []);
    });

    it('returns empty array for header-only input', function headerOnly() {
      assert.deepEqual(parseCursor('Available models\n'), []);
    });
  });

  describe('tier classification', function tierClassification() {
    let fixture;
    let models;

    it('loads fixture', async function loadFixture() {
      fixture = await readFile(join(dir, 'fixtures', 'cursor-models.txt'), 'utf8');
      models = parseCursor(fixture);
    });

    it('classifies -low suffix as fast', function lowIsFast() {
      const m = models.find(function find(m) { return m.id === 'gpt-5.3-codex-low'; });
      assert.equal(m.tier, 'fast');
    });

    it('classifies -mini suffix as fast', function miniIsFast() {
      const m = models.find(function find(m) { return m.id === 'gpt-5.1-codex-mini'; });
      assert.equal(m.tier, 'fast');
    });

    it('classifies o4-mini as fast', function o4MiniIsFast() {
      const m = models.find(function find(m) { return m.id === 'o4-mini'; });
      assert.equal(m.tier, 'fast');
    });

    it('classifies bare model (no suffix) as balanced', function bareIsBalanced() {
      const m = models.find(function find(m) { return m.id === 'gpt-5.3-codex'; });
      assert.equal(m.tier, 'balanced');
    });

    it('classifies sonnet (non-thinking) as balanced', function sonnetIsBalanced() {
      const m = models.find(function find(m) { return m.id === 'sonnet-4.5'; });
      assert.equal(m.tier, 'balanced');
    });

    it('classifies sonnet-thinking as balanced', function sonnetThinkingIsBalanced() {
      const m = models.find(function find(m) { return m.id === 'sonnet-4.5-thinking'; });
      assert.equal(m.tier, 'balanced');
    });

    it('classifies -xhigh suffix as powerful', function xhighIsPowerful() {
      const m = models.find(function find(m) { return m.id === 'gpt-5.3-codex-xhigh'; });
      assert.equal(m.tier, 'powerful');
    });

    it('classifies -max suffix as powerful', function maxIsPowerful() {
      const m = models.find(function find(m) { return m.id === 'gpt-5.1-codex-max'; });
      assert.equal(m.tier, 'powerful');
    });

    it('classifies -high suffix as powerful', function highIsPowerful() {
      const m = models.find(function find(m) { return m.id === 'gpt-5.3-codex-high'; });
      assert.equal(m.tier, 'powerful');
    });

    it('classifies opus as powerful', function opusIsPowerful() {
      const m = models.find(function find(m) { return m.id === 'opus-4.6-thinking'; });
      assert.equal(m.tier, 'powerful');
    });

    it('classifies o3 as powerful', function o3IsPowerful() {
      const m = models.find(function find(m) { return m.id === 'o3'; });
      assert.equal(m.tier, 'powerful');
    });
  });

  describe('#tiers()', function tiersTests() {
    let fixture;
    let tierMap;

    it('builds tier map from fixture', async function buildTierMap() {
      fixture = await readFile(join(dir, 'fixtures', 'cursor-models.txt'), 'utf8');
      const models = parseCursor(fixture);
      tierMap = tiers(models);
    });

    it('has fast tier with openai provider', function fastTier() {
      assert.ok(tierMap.fast, 'should have fast tier');
      assert.ok(tierMap.fast.openai, 'fast should have openai');
      // cursor-agent doesn't list haiku models, so no anthropic fast tier
      assert.equal(tierMap.fast.anthropic, undefined, 'no anthropic fast models in cursor');
    });

    it('has balanced tier with both providers', function balancedTier() {
      assert.ok(tierMap.balanced, 'should have balanced tier');
      assert.ok(tierMap.balanced.openai, 'balanced should have openai');
      assert.ok(tierMap.balanced.anthropic, 'balanced should have anthropic');
    });

    it('has powerful tier with both providers', function powerfulTier() {
      assert.ok(tierMap.powerful, 'should have powerful tier');
      assert.ok(tierMap.powerful.openai, 'powerful should have openai');
      assert.ok(tierMap.powerful.anthropic, 'powerful should have anthropic');
    });

    it('prefers marked models (default/current) for tier selection', function prefersMarked() {
      assert.equal(tierMap.powerful.anthropic, 'opus-4.6-thinking',
        'default-marked opus should be selected for powerful/anthropic');
      assert.equal(tierMap.balanced.anthropic, 'sonnet-4.5-thinking',
        'current-marked sonnet-thinking should be selected for balanced/anthropic');
    });

    it('returns empty object for empty model list', function emptyModels() {
      const result = tiers([]);
      assert.deepEqual(result, {});
    });
  });

  describe('#validate()', function validateTests() {
    it('returns true when discovery has no data for backend', function noDiscoveryData() {
      assert.equal(validate('any-model', 'claude', new Map()), true);
    });

    it('returns true when discovered is undefined', function undefinedDiscovery() {
      assert.equal(validate('any-model', 'claude', undefined), true);
    });

    it('returns true when model exists in discovered list', function modelExists() {
      const discovered = new Map([
        ['cursor', {
          models: [
            { id: 'gpt-5.3-codex', provider: 'openai', tier: 'balanced' },
            { id: 'opus-4.6-thinking', provider: 'anthropic', tier: 'powerful' }
          ]
        }]
      ]);
      assert.equal(validate('gpt-5.3-codex', 'cursor', discovered), true);
      assert.equal(validate('opus-4.6-thinking', 'cursor', discovered), true);
    });

    it('returns false when model is not in discovered list', function modelMissing() {
      const discovered = new Map([
        ['cursor', {
          models: [
            { id: 'gpt-5.3-codex', provider: 'openai', tier: 'balanced' }
          ]
        }]
      ]);
      assert.equal(validate('gpt-5-mini', 'cursor', discovered), false);
    });

    it('returns true when backend has empty model list', function emptyModelList() {
      const discovered = new Map([['cursor', { models: [] }]]);
      assert.equal(validate('any-model', 'cursor', discovered), true);
    });
  });
});
