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
      const [a, b] = definitions(['loreli', 'loreli:openai']);
      assert.notEqual(a.color, b.color);
    });

    it('sets description for loreli label', function loreliDescription() {
      const result = definitions(['loreli']);
      assert.equal(result[0].description, 'Managed by Loreli agent orchestration');
    });

    it('sets description for loreli:anthropic', function providerDescription() {
      const result = definitions(['loreli:anthropic']);
      assert.equal(result[0].description, 'AI provider: anthropic');
    });

    it('sets description for loreli:planner', function roleDescription() {
      const result = definitions(['loreli:planner']);
      assert.equal(result[0].description, 'Agent role: planner');
    });

    it('sets description for loreli:approved', function approvedDescription() {
      const result = definitions(['loreli:approved']);
      assert.equal(result[0].description, 'Plan discussion approved for promotion to issue');
    });

    it('sets description for loreli:changes-requested', function changesRequestedDescription() {
      const result = definitions(['loreli:changes-requested']);
      assert.equal(result[0].description, 'Plan discussion needs revision');
    });

    it('sets fallback description for unknown loreli: suffix', function unknownSuffix() {
      const result = definitions(['loreli:custom-thing']);
      assert.equal(result[0].description, 'Loreli: custom-thing');
    });

    it('sets empty description for non-loreli labels', function unknownDescription() {
      const result = definitions(['custom-label']);
      assert.equal(result[0].description, '');
    });

    it('handles a full label set from identity.labels()', function fullSet() {
      const names = ['loreli', 'loreli:anthropic', 'loreli:claude-sonnet-4', 'loreli:action'];
      const result = definitions(names);
      assert.equal(result.length, 4);
      assert.equal(result[0].name, 'loreli');
      assert.equal(result[1].name, 'loreli:anthropic');
      assert.equal(result[2].name, 'loreli:claude-sonnet-4');
      assert.equal(result[3].name, 'loreli:action');
    });

    it('handles empty input', function emptyInput() {
      const result = definitions([]);
      assert.deepEqual(result, []);
    });
  });
});
