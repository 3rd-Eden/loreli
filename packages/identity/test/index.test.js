import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Identity, Registry } from '../src/index.js';

describe('loreli/identity', function loreliIdentity() {
  describe('Identity', function identityClass() {
    it('holds name, faction, provider, model, and theme', function holdsProperties() {
      const id = new Identity({
        name: 'optimus',
        instance: 0,
        faction: 'autobots',
        provider: 'openai',
        model: 'gpt-4o',
        theme: 'transformers'
      });

      assert.equal(id.name, 'optimus-0');
      assert.equal(id.faction, 'autobots');
      assert.equal(id.provider, 'openai');
      assert.equal(id.model, 'gpt-4o');
      assert.equal(id.theme, 'transformers');
    });

    it('formats name as {character}-{instance}', function formatsName() {
      const id = new Identity({ name: 'megatron', instance: 3, faction: 'decepticons', provider: 'anthropic', model: 'claude', theme: 'transformers' });
      assert.equal(id.name, 'megatron-3');
    });

    it('exposes the raw character name', function rawCharacter() {
      const id = new Identity({ name: 'charizard', instance: 0, faction: 'fire', provider: 'openai', model: 'gpt-4o', theme: 'pokemon' });
      assert.equal(id.character, 'charizard');
    });

    it('serializes to JSON', function serializesToJson() {
      const id = new Identity({ name: 'thor', instance: 1, faction: 'avengers', provider: 'openai', model: 'gpt-4o', theme: 'marvel' });
      const json = JSON.parse(JSON.stringify(id));
      assert.equal(json.name, 'thor-1');
      assert.equal(json.provider, 'openai');
      assert.equal(json.theme, 'marvel');
    });

    describe('#labels', function labelsMethod() {
      it('returns loreli and provider labels', function baseLabelSet() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const labels = id.labels();
        assert.ok(labels.includes('loreli'));
        assert.ok(labels.includes('provider:openai'));
        assert.ok(labels.includes('model:gpt-4o'));
      });

      it('includes role when provided', function includesRole() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const labels = id.labels('action');
        assert.ok(labels.includes('role:action'));
      });

      it('omits role label when role is not provided', function omitsRole() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const labels = id.labels();
        assert.ok(!labels.some(function hasRole(l) { return l.startsWith('role:'); }));
      });

      it('uses display name for model labels', function displaysModelName() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude-sonnet-4-20250514', theme: 'transformers'
        });
        const labels = id.labels();
        assert.ok(labels.includes('model:claude-sonnet-4'), 'Should use display name');
        assert.ok(!labels.includes('model:claude-sonnet-4-20250514'), 'Should not use raw model');
      });

      it('omits model label when model is empty', function omitsEmptyModel() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: '', theme: 'transformers'
        });
        const labels = id.labels();
        assert.ok(!labels.some(function hasModel(l) { return l.startsWith('model:'); }));
      });

      it('returns correct labels for anthropic provider', function anthropicLabels() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude-opus-4-20250514', theme: 'transformers'
        });
        const labels = id.labels('reviewer');
        assert.deepEqual(labels, [
          'loreli',
          'provider:anthropic',
          'model:claude-opus-4',
          'role:reviewer'
        ]);
      });
    });
  });

  describe('Registry', function registryClass() {
    let registry;

    beforeEach(function setup() {
      registry = new Registry();
    });

    describe('#acquire', function acquire() {
      it('returns an Identity for a given theme and provider', function returnsIdentity() {
        const id = registry.acquire('transformers', 'openai');
        assert.ok(id instanceof Identity);
        assert.equal(id.provider, 'openai');
        assert.equal(id.theme, 'transformers');
        assert.equal(id.faction, 'autobots');
      });

      it('returns a Decepticon for Anthropic on transformers theme', function yinYang() {
        const id = registry.acquire('transformers', 'anthropic');
        assert.equal(id.faction, 'decepticons');
      });

      it('assigns different character names on successive calls', function uniqueNames() {
        const a = registry.acquire('transformers', 'openai');
        const b = registry.acquire('transformers', 'openai');
        assert.notEqual(a.name, b.name);
      });

      it('increments instance number when character is reused', function incrementsInstance() {
        // Exhaust the 10 character names, then acquire one more
        for (let i = 0; i < 10; i++) {
          registry.acquire('transformers', 'openai');
        }
        const id = registry.acquire('transformers', 'openai');
        assert.ok(id.name.endsWith('-1'), `Expected instance 1, got: ${id.name}`);
      });

      it('works with all supported themes', function allThemes() {
        for (const theme of ['transformers', 'pokemon', 'marvel', 'digimon']) {
          const id = registry.acquire(theme, 'openai');
          assert.equal(id.theme, theme);
        }
      });

      it('throws for unknown theme', function unknownTheme() {
        assert.throws(() => registry.acquire('starwars', 'openai'), { message: /theme/ });
      });

      it('throws for unknown provider', function unknownProvider() {
        assert.throws(() => registry.acquire('transformers', 'google'), { message: /provider/ });
      });
    });

    describe('#release', function release() {
      it('frees a name back to the pool', function freesName() {
        const id = registry.acquire('transformers', 'openai');
        registry.release(id);
        assert.equal(registry.active().length, 0);
      });
    });

    describe('#active', function active() {
      it('returns all active identities', function returnsActive() {
        registry.acquire('transformers', 'openai');
        registry.acquire('transformers', 'anthropic');
        assert.equal(registry.active().length, 2);
      });
    });

    describe('#opposite', function opposite() {
      it('returns the opposing provider for yin/yang pairing', function opposingProvider() {
        const id = registry.acquire('transformers', 'openai');
        const opp = registry.opposite(id);
        assert.equal(opp.provider, 'anthropic');
        assert.equal(opp.faction, 'decepticons');
      });

      it('returns anthropic opposite for openai', function anthropicOpposite() {
        const id = registry.acquire('pokemon', 'openai');
        const opp = registry.opposite(id);
        assert.equal(opp.provider, 'anthropic');
        assert.equal(opp.faction, 'water');
      });

      it('returns openai opposite for anthropic', function openaiOpposite() {
        const id = registry.acquire('marvel', 'anthropic');
        const opp = registry.opposite(id);
        assert.equal(opp.provider, 'openai');
        assert.equal(opp.faction, 'avengers');
      });
    });

    describe('theme data', function themeData() {
      it('transformers has autobots and decepticons', function transformersTheme() {
        const yang = registry.acquire('transformers', 'openai');
        const yin = registry.acquire('transformers', 'anthropic');
        assert.equal(yang.faction, 'autobots');
        assert.equal(yin.faction, 'decepticons');
      });

      it('pokemon has fire and water', function pokemonTheme() {
        const yang = registry.acquire('pokemon', 'openai');
        const yin = registry.acquire('pokemon', 'anthropic');
        assert.equal(yang.faction, 'fire');
        assert.equal(yin.faction, 'water');
      });

      it('marvel has avengers and xmen', function marvelTheme() {
        const yang = registry.acquire('marvel', 'openai');
        const yin = registry.acquire('marvel', 'anthropic');
        assert.equal(yang.faction, 'avengers');
        assert.equal(yin.faction, 'xmen');
      });

      it('digimon has vaccine and virus', function digimonTheme() {
        const yang = registry.acquire('digimon', 'openai');
        const yin = registry.acquire('digimon', 'anthropic');
        assert.equal(yang.faction, 'vaccine');
        assert.equal(yin.faction, 'virus');
      });

      it('each faction has at least 10 characters', function tenCharacters() {
        for (const theme of ['transformers', 'pokemon', 'marvel', 'digimon']) {
          for (let i = 0; i < 10; i++) {
            const id = registry.acquire(theme, 'openai');
            assert.ok(id.name, `Failed to acquire identity #${i} for ${theme}`);
          }
        }
      });
    });
  });
});
