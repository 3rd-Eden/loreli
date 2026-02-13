import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { definitions } from '../src/labels.js';

describe('loreli/hub/labels', function loreliHubLabels() {
  describe('#definitions', function definitionsTests() {
    it('returns an array of label objects', function returnsArray() {
      const result = definitions(['loreli']);
      assert.ok(Array.isArray(result));
      assert.equal(result.length, 1);
    });

    it('each label has name, color, and description', function hasShape() {
      const result = definitions(['loreli']);
      const label = result[0];
      assert.equal(typeof label.name, 'string');
      assert.equal(typeof label.color, 'string');
      assert.equal(typeof label.description, 'string');
    });

    it('generates a hex color string without # prefix', function colorFormat() {
      const result = definitions(['loreli']);
      assert.ok(!result[0].color.includes('#'), 'Color should not include #');
      assert.ok(/^[0-9a-f]{6}$/i.test(result[0].color), 'Color should be 6 hex chars');
    });

    it('produces deterministic colors (same name = same color)', function deterministic() {
      const first = definitions(['loreli'])[0].color;
      const second = definitions(['loreli'])[0].color;
      assert.equal(first, second);
    });

    it('produces different colors for different names', function differentColors() {
      const [a, b] = definitions(['loreli', 'provider:openai']);
      assert.notEqual(a.color, b.color);
    });

    it('sets description for loreli label', function loreliDescription() {
      const result = definitions(['loreli']);
      assert.equal(result[0].description, 'Managed by Loreli agent orchestration');
    });

    it('sets description for provider labels', function providerDescription() {
      const result = definitions(['provider:anthropic']);
      assert.equal(result[0].description, 'AI provider: anthropic');
    });

    it('sets description for model labels', function modelDescription() {
      const result = definitions(['model:claude-sonnet-4']);
      assert.equal(result[0].description, 'AI model: claude-sonnet-4');
    });

    it('sets description for role labels', function roleDescription() {
      const result = definitions(['role:action']);
      assert.equal(result[0].description, 'Agent role: action');
    });

    it('sets empty description for unknown prefixes', function unknownDescription() {
      const result = definitions(['custom-label']);
      assert.equal(result[0].description, '');
    });

    it('handles a full label set from identity.labels()', function fullSet() {
      const names = ['loreli', 'provider:anthropic', 'model:claude-sonnet-4', 'role:action'];
      const result = definitions(names);
      assert.equal(result.length, 4);
      assert.equal(result[0].name, 'loreli');
      assert.equal(result[1].name, 'provider:anthropic');
      assert.equal(result[2].name, 'model:claude-sonnet-4');
      assert.equal(result[3].name, 'role:action');
    });

    it('handles empty input', function emptyInput() {
      const result = definitions([]);
      assert.deepEqual(result, []);
    });
  });
});
