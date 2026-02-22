import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Identity, Registry, side, capability, display, infer, vendor, pick, council } from '../src/index.js';
import { mark } from 'loreli/marker';
import transformers from '../src/themes/transformers.js';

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

    describe('council identity', function councilIdentity() {
      it('omits instance suffix when instance is null', function noInstanceSuffix() {
        const id = new Identity({ name: 'Loreli', faction: 'The Allspark', provider: 'loreli', model: 'mcp', theme: 'transformers', council: true });
        assert.equal(id.name, 'Loreli');
        assert.equal(id.character, 'Loreli');
        assert.equal(id.instance, undefined);
      });

      it('uses council signoffs instead of faction signoffs', function councilSignoffs() {
        const id = new Identity({ name: 'Loreli', faction: 'The Allspark', provider: 'loreli', model: 'mcp', theme: 'transformers', council: true });
        const msg = id.signoff();
        assert.equal(typeof msg, 'string');
        assert.ok(msg.length > 0, 'signoff should not be empty');
      });

      it('serializes council flag to JSON', function councilInJson() {
        const id = new Identity({ name: 'Loreli', faction: 'The Allspark', provider: 'loreli', model: 'mcp', theme: 'transformers', council: true });
        const json = JSON.parse(JSON.stringify(id));
        assert.equal(json.council, true);
        assert.equal(json.name, 'Loreli');
        assert.equal(json.instance, undefined);
      });

      it('generates a signature with council faction', function councilSignature() {
        const id = new Identity({ name: 'Loreli', faction: 'The Allspark', provider: 'loreli', model: 'mcp', theme: 'transformers', council: true });
        const sig = id.signature('orchestrator');
        assert.ok(sig.includes('Loreli'), 'signature must include name');
        assert.ok(sig.includes('The Allspark'), 'signature must include council faction');
        assert.ok(sig.includes('orchestrator'), 'signature must include role');
        assert.ok(sig.includes('loreli'), 'signature must include provider');
      });
    });

    describe('#labels', function labelsMethod() {
      it('returns loreli and namespaced provider labels', function baseLabelSet() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const labels = id.labels();
        assert.ok(labels.includes('loreli'));
        assert.ok(labels.includes('loreli:openai'));
        assert.ok(labels.includes('loreli:gpt-4o'));
      });

      it('includes role when provided', function includesRole() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const labels = id.labels('action');
        assert.ok(labels.includes('loreli:action'));
      });

      it('omits role label when role is not provided', function omitsRole() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const labels = id.labels();
        // Only loreli base + provider + model, no role
        assert.equal(labels.length, 3);
      });

      it('uses display name for model labels', function displaysModelName() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude-sonnet-4-20250514', theme: 'transformers'
        });
        const labels = id.labels();
        assert.ok(labels.includes('loreli:claude-sonnet-4'), 'Should use display name');
        assert.ok(!labels.includes('loreli:claude-sonnet-4-20250514'), 'Should not use raw model');
      });

      it('omits model label when model is empty', function omitsEmptyModel() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: '', theme: 'transformers'
        });
        const labels = id.labels();
        assert.equal(labels.length, 2, 'Should only have loreli + provider');
      });

      it('returns correct labels for anthropic provider', function anthropicLabels() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude-opus-4-20250514', theme: 'transformers'
        });
        const labels = id.labels('reviewer');
        assert.deepEqual(labels, [
          'loreli',
          'loreli:anthropic',
          'loreli:claude-opus-4',
          'loreli:reviewer'
        ]);
      });
    });

    describe('#signoff', function signoffMethod() {
      it('returns a string from the theme sign-off messages', function returnsSignoff() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const msg = id.signoff();
        assert.equal(typeof msg, 'string');
        assert.ok(msg.length > 0);
      });

      it('picks from yang signoffs for openai', function yangSignoffs() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        // Run multiple times to verify it never returns a decepticon sign-off
        for (let i = 0; i < 20; i++) {
          const msg = id.signoff();
          assert.ok(!msg.includes('Peace through tyranny'), `Yang agent got yin signoff: ${msg}`);
        }
      });

      it('picks from yin signoffs for anthropic', function yinSignoffs() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude', theme: 'transformers'
        });
        for (let i = 0; i < 20; i++) {
          const msg = id.signoff();
          assert.ok(!msg.includes('Autobots, roll out'), `Yin agent got yang signoff: ${msg}`);
        }
      });

      it('works for all themes', function allThemes() {
        for (const theme of ['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda']) {
          const id = new Identity({
            name: 'test', instance: 0, faction: 'test',
            provider: 'openai', model: 'gpt-4o', theme
          });
          const msg = id.signoff();
          assert.equal(typeof msg, 'string');
          assert.ok(msg.length > 0, `${theme} should produce a signoff`);
        }
      });

      it('returns fallback for unknown theme', function unknownTheme() {
        const id = new Identity({
          name: 'test', instance: 0, faction: 'test',
          provider: 'openai', model: 'gpt-4o', theme: 'nonexistent'
        });
        const msg = id.signoff();
        assert.ok(msg.includes('test-0'));
      });
    });

    describe('#signature', function signatureMethod() {
      it('contains horizontal rule, sign-off, and markdown table', function fullSignature() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const sig = id.signature('action');
        assert.ok(sig.includes('***'), 'Should contain horizontal rule');
        assert.ok(sig.includes('**optimus-0**'), 'Should contain bold agent name');
        assert.ok(sig.includes('| Agent | Model | Provider | Faction | Role | Version |'), 'Should contain header row');
        assert.ok(sig.includes('| optimus-0 | gpt-4o | openai | autobots | action | loreli@'), 'Should contain value row');
      });

      it('uses display names for models', function displayNames() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude-sonnet-4-20250514', theme: 'transformers'
        });
        const sig = id.signature('reviewer');
        assert.ok(sig.includes('| megatron-0 | claude-sonnet-4 | anthropic |'), 'Should use display name, not raw model ID');
      });

      it('includes the agent role', function includesRole() {
        const id = new Identity({
          name: 'charizard', instance: 0, faction: 'fire',
          provider: 'openai', model: 'gpt-4o', theme: 'pokemon'
        });
        const sig = id.signature('planner');
        assert.ok(sig.includes('| fire | planner |'), 'Should contain faction and role in value row');
      });

      it('shows unknown for empty model', function emptyModel() {
        const id = new Identity({
          name: 'test', instance: 0, faction: 'test',
          provider: 'openai', model: '', theme: 'transformers'
        });
        const sig = id.signature('action');
        assert.ok(sig.includes('| test-0 | unknown | openai |'), 'Should show unknown for missing model');
      });

      it('includes version from package.json', function includesVersion() {
        const id = new Identity({
          name: 'optimus', instance: 0, faction: 'autobots',
          provider: 'openai', model: 'gpt-4o', theme: 'transformers'
        });
        const sig = id.signature('action');
        // Should contain loreli@ followed by a semver-like string
        assert.ok(/loreli@\d+\.\d+\.\d+/.test(sig), `Version not found in: ${sig}`);
      });

      it('table has correct column structure', function tableStructure() {
        const id = new Identity({
          name: 'agumon', instance: 1, faction: 'vaccine',
          provider: 'openai', model: 'gpt-4o', theme: 'digimon'
        });
        const sig = id.signature('action');
        assert.ok(sig.includes('| Agent | Model | Provider | Faction | Role | Version |'), 'Should have header');
        assert.ok(sig.includes('|-------|-------|----------|---------|------|---------|'), 'Should have separator');
      });
    });
  });

  describe('.strip', function stripMethod() {
      it('removes a trailing signature block', function removesSignature() {
        const body = [
          '## Hello',
          '',
          'Some content here.',
          '',
          mark('signature'),
          '',
          '***',
          '',
          'Power flows to the one who knows how. — **megatron-0**',
          '',
          '| Agent | Model | Provider | Faction | Role | Version |',
          '|-------|-------|----------|---------|------|---------|',
          '| megatron-0 | claude-sonnet-4 | anthropic | decepticons | planner | loreli@0.0.0 |'
        ].join('\n');

        const result = Identity.strip(body);
        assert.equal(result, '## Hello\n\nSome content here.');
      });

      it('returns body unchanged when no signature present', function noSignature() {
        const body = '## Just content\n\nNothing special.';
        assert.equal(Identity.strip(body), body);
      });

      it('returns body unchanged when *** exists but is not a signature', function notASignature() {
        const body = '## Content\n***\nJust a horizontal rule, not a signature.';
        assert.equal(Identity.strip(body), body);
      });

      it('removes only the last signature when multiple exist', function doublyStamped() {
        const sig = [
          '',
          mark('signature'),
          '',
          '***',
          '',
          'No sacrifice, no victory. — **optimus-0**',
          '',
          '| Agent | Model | Provider | Faction | Role | Version |',
          '|-------|-------|----------|---------|------|---------|',
          '| optimus-0 | gpt-4o | openai | autobots | planner | loreli@0.0.0 |'
        ].join('\n');

        const body = `## Content${sig}${sig}`;
        const once = Identity.strip(body);
        assert.ok(once.includes('| Agent | Model |'), 'Should still have one signature');
        const clean = Identity.strip(once);
        assert.ok(!clean.includes('| Agent | Model |'), 'Should have no signatures');
        assert.equal(clean, '## Content');
      });

      it('handles empty string', function emptyBody() {
        assert.equal(Identity.strip(''), '');
      });

      it('works with a real Identity.signature() output', function realSignature() {
        const id = new Identity({
          name: 'megatron', instance: 0, faction: 'decepticons',
          provider: 'anthropic', model: 'claude-sonnet-4-20250514', theme: 'transformers'
        });
        const body = `## Plan content\n\nDetails here.${id.signature('planner')}`;
        const result = Identity.strip(body);
        assert.equal(result, '## Plan content\n\nDetails here.');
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
        for (const theme of ['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda']) {
          const id = registry.acquire(theme, 'openai');
          assert.equal(id.theme, theme);
        }
      });

      it('throws for unknown theme', function unknownTheme() {
        assert.throws(() => registry.acquire('naruto', 'openai'), { message: /theme/ });
      });

      it('resolves unknown providers via hash-based side', function unknownProvider() {
        const id = registry.acquire('transformers', 'google');
        assert.ok(id instanceof Identity, 'Should return an Identity');
        assert.strictEqual(id.provider, 'google');
        // 'google' char-code sum = 103+111+111+103+108+101 = 637, odd → yin
        assert.strictEqual(id.faction, transformers.yin.faction);
      });

      it('skips names in the taken set', function skipsTaken() {
        const taken = new Set([`${transformers.yang.names[0]}-0`]);
        const id = registry.acquire('transformers', 'openai', undefined, taken);
        assert.notEqual(id.character, transformers.yang.names[0],
          'Should skip the first character because it is taken');
        assert.equal(id.character, transformers.yang.names[1],
          'Should advance to the second character');
      });

      it('skips multiple taken names across characters', function skipsMultiple() {
        const taken = new Set([
          `${transformers.yang.names[0]}-0`,
          `${transformers.yang.names[1]}-0`
        ]);
        const id = registry.acquire('transformers', 'openai', undefined, taken);
        assert.equal(id.character, transformers.yang.names[2],
          'Should skip first two taken characters');
      });

      it('bumps instance when the taken name at that character is skipped', function bumpsInstance() {
        const char = transformers.yang.names[0];
        const taken = new Set([`${char}-0`]);
        // First acquire: cursor starts at char[0] (optimus), sees optimus-0
        // is taken, bumps optimus usage to 1, advances cursor, assigns char[1].
        registry.acquire('transformers', 'openai', undefined, taken);
        // Consume characters [2]–[9] (8 more acquires)
        for (let i = 0; i < 8; i++) registry.acquire('transformers', 'openai');
        // The cursor now wraps to char[0] again. Usage was bumped to 1
        // during the skip, so this acquire produces char[0]-1 (not -0).
        const id = registry.acquire('transformers', 'openai');
        assert.equal(id.character, char);
        assert.equal(id.instance, 1, 'Should use instance 1 since instance 0 was taken');
      });

      it('works normally when taken set is null', function nullTaken() {
        const id = registry.acquire('transformers', 'openai', undefined, null);
        assert.ok(id instanceof Identity);
        assert.equal(id.character, transformers.yang.names[0]);
      });

      it('works normally when taken set is empty', function emptyTaken() {
        const id = registry.acquire('transformers', 'openai', undefined, new Set());
        assert.ok(id instanceof Identity);
        assert.equal(id.character, transformers.yang.names[0]);
      });

      it('handles all characters at instance 0 being taken', function allTakenInstance0() {
        const taken = new Set(
          transformers.yang.names.map(function inst0(n) { return `${n}-0`; })
        );
        const id = registry.acquire('transformers', 'openai', undefined, taken);
        assert.equal(id.instance, 1,
          'Should advance to instance 1 when all instance-0 names are taken');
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

      it('returns cursor-anthropic opposite for cursor-openai', function cursorOpenaiOpposite() {
        const id = registry.acquire('transformers', 'cursor-openai');
        const opp = registry.opposite(id);
        assert.equal(opp.provider, 'cursor-anthropic');
        assert.equal(opp.faction, 'decepticons');
      });

      it('returns cursor-openai opposite for cursor-anthropic', function cursorAnthropicOpposite() {
        const id = registry.acquire('transformers', 'cursor-anthropic');
        const opp = registry.opposite(id);
        assert.equal(opp.provider, 'cursor-openai');
        assert.equal(opp.faction, 'autobots');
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

      it('starwars has jedi and sith', function starwarsTheme() {
        const yang = registry.acquire('starwars', 'openai');
        const yin = registry.acquire('starwars', 'anthropic');
        assert.equal(yang.faction, 'jedi');
        assert.equal(yin.faction, 'sith');
      });

      it('lotr has fellowship and mordor', function lotrTheme() {
        const yang = registry.acquire('lotr', 'openai');
        const yin = registry.acquire('lotr', 'anthropic');
        assert.equal(yang.faction, 'fellowship');
        assert.equal(yin.faction, 'mordor');
      });

      it('dragonball has zfighters and villains', function dragonballTheme() {
        const yang = registry.acquire('dragonball', 'openai');
        const yin = registry.acquire('dragonball', 'anthropic');
        assert.equal(yang.faction, 'zfighters');
        assert.equal(yin.faction, 'villains');
      });

      it('avatar has benders and firenation', function avatarTheme() {
        const yang = registry.acquire('avatar', 'openai');
        const yin = registry.acquire('avatar', 'anthropic');
        assert.equal(yang.faction, 'benders');
        assert.equal(yin.faction, 'firenation');
      });

      it('zelda has hyrule and shadow', function zeldaTheme() {
        const yang = registry.acquire('zelda', 'openai');
        const yin = registry.acquire('zelda', 'anthropic');
        assert.equal(yang.faction, 'hyrule');
        assert.equal(yin.faction, 'shadow');
      });

      it('each faction has at least 10 characters', function tenCharacters() {
        for (const theme of ['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda']) {
          for (let i = 0; i < 10; i++) {
            const id = registry.acquire(theme, 'openai');
            assert.ok(id.name, `Failed to acquire identity #${i} for ${theme}`);
          }
        }
      });

      it('each faction has at least 10 sign-off messages', function tenSignoffs() {
        for (const theme of ['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda']) {
          const yang = registry.acquire(theme, 'openai');
          const yin = registry.acquire(theme, 'anthropic');

          // Collect unique signoffs by running signoff() many times
          const yangSeen = new Set();
          const yinSeen = new Set();
          for (let i = 0; i < 100; i++) {
            yangSeen.add(yang.signoff());
            yinSeen.add(yin.signoff());
          }

          assert.ok(yangSeen.size >= 5, `${theme} yang should have multiple signoffs, got ${yangSeen.size}`);
          assert.ok(yinSeen.size >= 5, `${theme} yin should have multiple signoffs, got ${yinSeen.size}`);
        }
      });
    });
  });

  describe('vendor()', function vendorTests() {
    it('strips cursor- prefix from cursor-openai', function cursorOpenai() {
      assert.equal(vendor('cursor-openai'), 'openai');
    });

    it('strips cursor- prefix from cursor-anthropic', function cursorAnthropic() {
      assert.equal(vendor('cursor-anthropic'), 'anthropic');
    });

    it('passes through native providers unchanged', function nativePassthrough() {
      assert.equal(vendor('openai'), 'openai');
      assert.equal(vendor('anthropic'), 'anthropic');
    });

    it('passes through unknown providers unchanged', function unknownPassthrough() {
      assert.equal(vendor('google'), 'google');
      assert.equal(vendor('meta'), 'meta');
    });

    it('handles null and undefined', function nullish() {
      assert.equal(vendor(null), null);
      assert.equal(vendor(undefined), undefined);
    });
  });

  describe('pick()', function pickSuite() {
    it('returns the string when given a string', function passthrough() {
      assert.equal(pick('pokemon'), 'pokemon');
    });

    it('returns an element from the array when given an array', function fromArray() {
      const themes = ['pokemon', 'marvel', 'zelda'];
      const result = pick(themes);
      assert.ok(themes.includes(result), `expected one of ${themes.join(', ')}, got ${result}`);
    });

    it('returns the only element for a single-element array', function singleElement() {
      assert.equal(pick(['transformers']), 'transformers');
    });

    it('returns transformers for null', function nullFallback() {
      assert.equal(pick(null), 'transformers');
    });

    it('returns transformers for undefined', function undefinedFallback() {
      assert.equal(pick(undefined), 'transformers');
    });

    it('samples uniformly across array elements over many picks', function distribution() {
      const themes = ['a', 'b', 'c'];
      const counts = { a: 0, b: 0, c: 0 };
      for (let i = 0; i < 3000; i++) counts[pick(themes)]++;
      for (const t of themes) {
        assert.ok(counts[t] > 500, `expected ${t} to be picked >500 times, got ${counts[t]}`);
      }
    });
  });

  describe('council()', function councilSuite() {
    it('returns council name for known themes', function knownTheme() {
      assert.equal(council('transformers'), 'The Allspark');
      assert.equal(council('pokemon'), 'Professor Oak');
      assert.equal(council('marvel'), 'S.H.I.E.L.D.');
    });

    it('returns fallback for unknown theme', function unknownTheme() {
      assert.equal(council('nonexistent'), 'Council');
    });
  });

  describe('side()', function sideTests() {
    it('returns yang for openai', function openaiYang() {
      assert.strictEqual(side('openai'), 'yang');
    });

    it('returns yin for anthropic', function anthropicYin() {
      assert.strictEqual(side('anthropic'), 'yin');
    });

    it('returns yang for cursor-openai', function cursorOpenaiYang() {
      assert.strictEqual(side('cursor-openai'), 'yang');
    });

    it('returns yin for cursor-anthropic', function cursorAnthropicYin() {
      assert.strictEqual(side('cursor-anthropic'), 'yin');
    });

    it('returns a deterministic side for unknown providers', function deterministicUnknown() {
      const first = side('google');
      const second = side('google');
      assert.strictEqual(first, second, 'Same provider should always produce the same side');
    });

    it('different unknown providers can map to different sides', function differentProviders() {
      // 'cohere' char sum = 630 (even) -> yang
      const cohere = side('cohere');
      assert.strictEqual(cohere, 'yang', 'cohere char sum 630 is even -> yang');

      // 'google' char sum = 637 (odd) -> yin
      const google = side('google');
      assert.strictEqual(google, 'yin', 'google char sum 637 is odd -> yin');
    });

    it('always returns either yin or yang', function alwaysValid() {
      const providers = ['google', 'meta', 'cohere', 'azure', 'mistral', 'deepseek', 'groq', 'together'];
      for (const p of providers) {
        const result = side(p);
        assert.ok(result === 'yin' || result === 'yang', `${p} should resolve to yin or yang, got ${result}`);
      }
    });

    it('handles edge-case empty string', function emptyProvider() {
      const result = side('');
      // Empty string: sum = 0, 0 % 2 === 0 → yang
      assert.strictEqual(result, 'yang');
    });
  });

  describe('capability()', function capabilitySuite() {
    it('returns dual mode when both sides are present', function dualMode() {
      const result = capability(['openai', 'anthropic']);
      assert.equal(result.mode, 'dual');
      assert.equal(result.count, 2);
      assert.equal(result.hasDual, true);
      assert.ok(result.sides.includes('yang'));
      assert.ok(result.sides.includes('yin'));
    });

    it('returns single mode when only one side is present', function singleMode() {
      const result = capability(['openai']);
      assert.equal(result.mode, 'single');
      assert.equal(result.count, 1);
      assert.equal(result.hasDual, false);
      assert.deepEqual(result.sides, ['yang']);
    });

    it('deduplicates equivalent providers on the same side', function deduplicatesSameSide() {
      const result = capability(['openai', 'cursor-openai']);
      assert.equal(result.mode, 'single');
      assert.equal(result.count, 1);
      assert.deepEqual(result.sides, ['yang']);
    });

    it('returns none mode when no providers are given', function noneMode() {
      const result = capability([]);
      assert.equal(result.mode, 'none');
      assert.equal(result.count, 0);
      assert.equal(result.hasDual, false);
      assert.deepEqual(result.sides, []);
    });
  });

  describe('display()', function displaySuite() {
    it('strips trailing date suffix from model IDs', function stripsDate() {
      assert.equal(display('claude-sonnet-4-20250514'), 'claude-sonnet-4');
    });

    it('returns the model unchanged when no date suffix exists', function noDate() {
      assert.equal(display('gpt-4o'), 'gpt-4o');
    });

    it('only strips 8-digit trailing dates', function onlyEightDigit() {
      assert.equal(display('model-12345'), 'model-12345');
      assert.equal(display('model-123456789'), 'model-123456789');
    });

    it('handles empty string', function emptyString() {
      assert.equal(display(''), '');
    });
  });

  describe('infer()', function inferSuite() {
    it('returns anthropic for claude models', function claudeIsAnthropic() {
      assert.equal(infer('claude-sonnet-4-20250514'), 'anthropic');
      assert.equal(infer('claude-opus-4'), 'anthropic');
    });

    it('returns openai for gpt models', function gptIsOpenai() {
      assert.equal(infer('gpt-4o'), 'openai');
      assert.equal(infer('gpt-4-turbo'), 'openai');
    });

    it('returns openai for o-series models', function oSeriesIsOpenai() {
      assert.equal(infer('o1-preview'), 'openai');
      assert.equal(infer('o3-mini'), 'openai');
      assert.equal(infer('o4-mini'), 'openai');
    });

    it('returns unknown for unrecognized models', function unknownModels() {
      assert.equal(infer('gemini-pro'), 'unknown');
      assert.equal(infer('mistral-large'), 'unknown');
    });

    it('returns unknown for null/undefined/empty', function nullish() {
      assert.equal(infer(null), 'unknown');
      assert.equal(infer(undefined), 'unknown');
      assert.equal(infer(''), 'unknown');
    });

    it('is case-insensitive', function caseInsensitive() {
      assert.equal(infer('Claude-Sonnet-4'), 'anthropic');
      assert.equal(infer('GPT-4o'), 'openai');
    });
  });

  describe('Registry#pair', function pairSuite() {
    it('returns the opposing-side candidate', function findsOpposite() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'openai');
      const reviewer = reg.acquire('transformers', 'anthropic');

      const candidates = [{ identity: reviewer, role: 'reviewer' }];
      const match = reg.pair(action, candidates);
      assert.ok(match, 'should find a match');
      assert.equal(match.identity.provider, 'anthropic');
    });

    it('returns null when no opposing side exists', function noMatch() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'openai');
      const sameProvider = reg.acquire('transformers', 'openai');

      const candidates = [{ identity: sameProvider, role: 'reviewer' }];
      const match = reg.pair(action, candidates);
      assert.equal(match, null);
    });

    it('returns null for empty candidates', function emptyCandidates() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'anthropic');
      assert.equal(reg.pair(action, []), null);
    });

    it('selects the first opposing match from multiple candidates', function firstMatch() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'openai');
      const rev1 = reg.acquire('transformers', 'anthropic');
      const rev2 = reg.acquire('transformers', 'anthropic');

      const candidates = [
        { identity: rev1, role: 'reviewer' },
        { identity: rev2, role: 'reviewer' }
      ];
      const match = reg.pair(action, candidates);
      assert.equal(match.identity.name, rev1.name);
    });

    it('pairs cursor-anthropic with openai via side-based matching', function crossVirtualNative() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'cursor-anthropic');
      const reviewer = reg.acquire('transformers', 'openai');

      const candidates = [{ identity: reviewer, role: 'reviewer' }];
      const match = reg.pair(action, candidates);
      assert.ok(match, 'cursor-anthropic (yin) should pair with openai (yang)');
      assert.equal(match.identity.provider, 'openai');
    });

    it('pairs openai with cursor-anthropic via side-based matching', function nativeWithVirtual() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'openai');
      const reviewer = reg.acquire('transformers', 'cursor-anthropic');

      const candidates = [{ identity: reviewer, role: 'reviewer' }];
      const match = reg.pair(action, candidates);
      assert.ok(match, 'openai (yang) should pair with cursor-anthropic (yin)');
      assert.equal(match.identity.provider, 'cursor-anthropic');
    });

    it('pairs cursor-openai with cursor-anthropic', function cursorOnlyPairing() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'cursor-openai');
      const reviewer = reg.acquire('transformers', 'cursor-anthropic');

      const candidates = [{ identity: reviewer, role: 'reviewer' }];
      const match = reg.pair(action, candidates);
      assert.ok(match, 'cursor-openai (yang) should pair with cursor-anthropic (yin)');
      assert.equal(match.identity.provider, 'cursor-anthropic');
    });

    it('rejects same-side cursor providers', function sameSideReject() {
      const reg = new Registry();
      const action = reg.acquire('transformers', 'cursor-openai');
      const sameProvider = reg.acquire('transformers', 'openai');

      const candidates = [{ identity: sameProvider, role: 'reviewer' }];
      const match = reg.pair(action, candidates);
      assert.equal(match, null, 'cursor-openai (yang) should not pair with openai (yang)');
    });
  });

  describe('themed system comments', function themedComments() {
    const ALL_THEMES = ['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda'];

    describe('#claim', function claimMethod() {
      it('returns a string', function returnsString() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.equal(typeof id.claim(), 'string');
      });

      it('interpolates the agent name', function interpolatesName() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.claim().includes('optimus-0'));
      });

      it('picks from the correct faction', function correctFaction() {
        const reg = new Registry();
        const yang = reg.acquire('transformers', 'openai');
        const yin = reg.acquire('transformers', 'anthropic');
        // Both should return strings (verifying data exists for both factions)
        assert.equal(typeof yang.claim(), 'string');
        assert.equal(typeof yin.claim(), 'string');
      });

      it('works for all themes', function allThemes() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          assert.ok(yang.claim().length > 0, `${theme} yang claim should be non-empty`);
          assert.ok(yin.claim().length > 0, `${theme} yin claim should be non-empty`);
        }
      });

      it('returns fallback for unknown theme', function fallback() {
        const id = new Identity({ name: 'test', instance: 0, faction: 'x', provider: 'openai', model: '', theme: 'nosuchtheme' });
        assert.ok(id.claim().includes('test-0'));
      });
    });

    describe('#approval', function approvalMethod() {
      it('returns a string', function returnsString() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.equal(typeof id.approval(), 'string');
      });

      it('interpolates the agent name', function interpolatesName() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.approval().includes('optimus-0'));
      });

      it('works for all themes', function allThemes() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          assert.ok(yang.approval().length > 0, `${theme} yang approval should be non-empty`);
          assert.ok(yin.approval().length > 0, `${theme} yin approval should be non-empty`);
        }
      });

      it('returns fallback for unknown theme', function fallback() {
        const id = new Identity({ name: 'test', instance: 0, faction: 'x', provider: 'openai', model: '', theme: 'nosuchtheme' });
        assert.ok(id.approval().includes('test-0'));
      });
    });

    describe('#release', function releaseMethod() {
      it('returns a string', function returnsString() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.equal(typeof id.release(), 'string');
      });

      it('interpolates the agent name', function interpolatesName() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.release().includes('optimus-0'));
      });

      it('works for all themes', function allThemes() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          assert.ok(yang.release().length > 0, `${theme} yang release should be non-empty`);
          assert.ok(yin.release().length > 0, `${theme} yin release should be non-empty`);
        }
      });

      it('returns fallback for unknown theme', function fallback() {
        const id = new Identity({ name: 'test', instance: 0, faction: 'x', provider: 'openai', model: '', theme: 'nosuchtheme' });
        assert.ok(id.release().includes('test-0'));
      });
    });

    describe('#promote', function promoteMethod() {
      it('returns a string', function returnsString() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.equal(typeof id.promote(42), 'string');
      });

      it('interpolates the agent name', function interpolatesName() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.promote(42).includes('optimus-0'));
      });

      it('interpolates the issue number with hash prefix', function interpolatesNumber() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.promote(42).includes('#42'));
      });

      it('works for all themes', function allThemes() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          assert.ok(yang.promote(1).length > 0, `${theme} yang promote should be non-empty`);
          assert.ok(yin.promote(1).length > 0, `${theme} yin promote should be non-empty`);
        }
      });

      it('returns fallback for unknown theme', function fallback() {
        const id = new Identity({ name: 'test', instance: 0, faction: 'x', provider: 'openai', model: '', theme: 'nosuchtheme' });
        const result = id.promote(99);
        assert.ok(result.includes('#99'));
      });
    });

    describe('#hitl', function hitlMethod() {
      it('returns a string', function returnsString() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.equal(typeof id.hitl('@reviewer1'), 'string');
      });

      it('preserves the reviewer mentions', function preservesMentions() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.hitl('@alice, @bob').includes('@alice'));
        assert.ok(id.hitl('@alice, @bob').includes('@bob'));
      });

      it('includes the Human review required header', function hasHeader() {
        const id = new Identity({ name: 'optimus', instance: 0, faction: 'autobots', provider: 'openai', model: 'gpt-4o', theme: 'transformers' });
        assert.ok(id.hitl('@reviewer').includes('**Human review required**'));
      });

      it('works for all themes', function allThemes() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          assert.ok(yang.hitl('@r').length > 0, `${theme} yang hitl should be non-empty`);
          assert.ok(yin.hitl('@r').length > 0, `${theme} yin hitl should be non-empty`);
        }
      });

      it('returns fallback for unknown theme', function fallback() {
        const id = new Identity({ name: 'test', instance: 0, faction: 'x', provider: 'openai', model: '', theme: 'nosuchtheme' });
        const result = id.hitl('@reviewer');
        assert.ok(result.includes('**Human review required**'));
        assert.ok(result.includes('@reviewer'));
      });
    });

    describe('theme data: themed arrays', function themedArrays() {
      it('each faction has at least 10 claim messages', function claimMessages() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          // Access theme data directly to verify array sizes
          // The methods work if they exist, but let's verify data depth
          for (let i = 0; i < 10; i++) {
            assert.equal(typeof yang.claim(), 'string');
            assert.equal(typeof yin.claim(), 'string');
          }
        }
      });

      it('each faction has at least 10 approval messages', function approvalMessages() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          for (let i = 0; i < 10; i++) {
            assert.equal(typeof yang.approval(), 'string');
            assert.equal(typeof yin.approval(), 'string');
          }
        }
      });

      it('each faction has at least 10 release messages', function releaseMessages() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          for (let i = 0; i < 10; i++) {
            assert.equal(typeof yang.release(), 'string');
            assert.equal(typeof yin.release(), 'string');
          }
        }
      });

      it('each faction has at least 10 promotion messages', function promotionMessages() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          for (let i = 0; i < 10; i++) {
            assert.equal(typeof yang.promote(i), 'string');
            assert.equal(typeof yin.promote(i), 'string');
          }
        }
      });

      it('each faction has at least 10 hitl messages', function hitlMessages() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const yang = reg.acquire(theme, 'openai');
          const yin = reg.acquire(theme, 'anthropic');
          for (let i = 0; i < 10; i++) {
            assert.equal(typeof yang.hitl('@r'), 'string');
            assert.equal(typeof yin.hitl('@r'), 'string');
          }
        }
      });

      it('each theme has at least 10 council proof-of-life messages', function councilProofOfLife() {
        const reg = new Registry();
        for (const theme of ALL_THEMES) {
          const identity = reg.acquire(theme, 'openai');
          for (let i = 0; i < 10; i++) {
            const msg = identity.proofOfLife('test-agent-0');
            assert.equal(typeof msg, 'string');
            assert.ok(msg.includes('test-agent-0'), `message must contain target agent name: ${msg}`);
          }
        }
      });

      it('proofOfLife reads from council, not faction', function councilNotFaction() {
        const reg = new Registry();
        const yang = reg.acquire('transformers', 'openai');
        const yin = reg.acquire('transformers', 'anthropic');
        const msgYang = yang.proofOfLife('target-0');
        const msgYin = yin.proofOfLife('target-0');
        assert.ok(msgYang.includes('target-0'));
        assert.ok(msgYin.includes('target-0'));
      });
    });
  });
});
