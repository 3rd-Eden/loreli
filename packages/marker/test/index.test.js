import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mark, has, parse, strip } from '../src/index.js';

describe('loreli/marker', function loreliMarker() {
  describe('#mark', function markMethod() {
    it('produces an HTML comment with type only when no data provided', function typeOnly() {
      const result = mark('signature');
      assert.equal(result, '<!-- loreli:signature -->');
    });

    it('produces an HTML comment with type and key-value pairs', function withData() {
      const result = mark('claim', { agent: 'optimus-0' });
      assert.equal(result, '<!-- loreli:claim agent="optimus-0" -->');
    });

    it('supports multiple key-value pairs', function multipleKeys() {
      const result = mark('agent', { name: 'optimus-0', role: 'action' });
      assert.equal(result, '<!-- loreli:agent name="optimus-0" role="action" -->');
    });

    it('handles values with special characters', function specialChars() {
      const result = mark('test', { msg: 'hello world' });
      assert.equal(result, '<!-- loreli:test msg="hello world" -->');
    });

    it('treats empty data object same as no data', function emptyData() {
      const result = mark('signature', {});
      assert.equal(result, '<!-- loreli:signature -->');
    });

    it('throws when type is missing', function missingType() {
      assert.throws(function callMark() { mark(); }, { message: /type is required/ });
    });

    it('throws when type is empty string', function emptyType() {
      assert.throws(function callMark() { mark(''); }, { message: /type is required/ });
    });
  });

  describe('#has', function hasMethod() {
    it('returns true when the body contains the marker type', function found() {
      const body = 'Some text\n<!-- loreli:claim agent="optimus-0" -->\nMore text';
      assert.equal(has(body, 'claim'), true);
    });

    it('returns false when the body does not contain the marker type', function notFound() {
      const body = 'Some text\n<!-- loreli:agent name="optimus-0" -->\nMore text';
      assert.equal(has(body, 'claim'), false);
    });

    it('returns true for type-only markers', function typeOnly() {
      const body = 'Text\n<!-- loreli:signature -->\n***\nMore';
      assert.equal(has(body, 'signature'), true);
    });

    it('returns false for null or empty body', function nullBody() {
      assert.equal(has(null, 'claim'), false);
      assert.equal(has('', 'claim'), false);
      assert.equal(has(undefined, 'claim'), false);
    });

    it('does not match partial type names', function noPartialMatch() {
      const body = '<!-- loreli:claimed agent="x" -->';
      assert.equal(has(body, 'claim'), false);
    });

    it('matches markers anywhere in multiline body', function multiline() {
      const body = 'line1\nline2\n<!-- loreli:gate -->\nline3\nline4';
      assert.equal(has(body, 'gate'), true);
    });
  });

  describe('#parse', function parseMethod() {
    it('extracts key-value pairs from a marker', function extractsData() {
      const body = 'Text\n<!-- loreli:claim agent="optimus-0" -->\nMore';
      const result = parse(body, 'claim');
      assert.deepEqual(result, { agent: 'optimus-0' });
    });

    it('extracts multiple key-value pairs', function multipleKeys() {
      const body = '<!-- loreli:agent name="optimus-0" role="action" -->';
      const result = parse(body, 'agent');
      assert.deepEqual(result, { name: 'optimus-0', role: 'action' });
    });

    it('returns empty object for type-only markers', function typeOnly() {
      const body = '<!-- loreli:signature -->';
      const result = parse(body, 'signature');
      assert.deepEqual(result, {});
    });

    it('returns null when marker type is not found', function notFound() {
      const body = 'No markers here';
      const result = parse(body, 'claim');
      assert.equal(result, null);
    });

    it('returns null for null or empty body', function nullBody() {
      assert.equal(parse(null, 'claim'), null);
      assert.equal(parse('', 'claim'), null);
    });

    it('extracts values with spaces', function spacesInValues() {
      const body = '<!-- loreli:test msg="hello world" -->';
      const result = parse(body, 'test');
      assert.deepEqual(result, { msg: 'hello world' });
    });

    it('extracts from the first matching marker when duplicates exist', function firstMatch() {
      const body = '<!-- loreli:claim agent="first" -->\n<!-- loreli:claim agent="second" -->';
      const result = parse(body, 'claim');
      assert.deepEqual(result, { agent: 'first' });
    });
  });

  describe('#strip', function stripMethod() {
    it('removes the marker and everything after it', function removesTrailing() {
      const body = 'Content here\n<!-- loreli:signature -->\n***\n| Agent | table stuff |';
      const result = strip(body, 'signature');
      assert.equal(result, 'Content here');
    });

    it('returns body unchanged when marker is not found', function unchanged() {
      const body = 'No markers here';
      assert.equal(strip(body, 'signature'), 'No markers here');
    });

    it('returns empty string when marker is at the start', function atStart() {
      const body = '<!-- loreli:signature -->\n***\nStuff';
      const result = strip(body, 'signature');
      assert.equal(result, '');
    });

    it('preserves content before marker and trims trailing whitespace', function trims() {
      const body = 'First line\nSecond line\n\n<!-- loreli:signature -->\nRemoved';
      const result = strip(body, 'signature');
      assert.equal(result, 'First line\nSecond line');
    });

    it('returns body unchanged for null or empty body', function nullBody() {
      assert.equal(strip(null, 'signature'), null);
      assert.equal(strip('', 'signature'), '');
    });

    it('only strips the specified marker type', function specificType() {
      const body = '<!-- loreli:agent name="x" -->\nContent\n<!-- loreli:signature -->\nRemoved';
      const result = strip(body, 'signature');
      assert.equal(result, '<!-- loreli:agent name="x" -->\nContent');
    });
  });
});
