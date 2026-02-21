import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mark, has, parse, strip, stripLast, excise } from '../src/index.js';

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

    it('handles values with spaces', function spaces() {
      const result = mark('test', { msg: 'hello world' });
      assert.equal(result, '<!-- loreli:test msg="hello world" -->');
    });

    it('encodes double quotes in values', function encodesQuotes() {
      const result = mark('parent', { objective: 'Fix the "login" bug' });
      assert.equal(result, '<!-- loreli:parent objective="Fix the &quot;login&quot; bug" -->');
    });

    it('encodes ampersands in values', function encodesAmpersands() {
      const result = mark('test', { val: 'A & B' });
      assert.equal(result, '<!-- loreli:test val="A &amp; B" -->');
    });

    it('encodes angle brackets in values', function encodesAngleBrackets() {
      const result = mark('test', { val: '<script>' });
      assert.equal(result, '<!-- loreli:test val="&lt;script&gt;" -->');
    });

    it('encodes --> sequences to prevent HTML comment breakout', function encodesCommentClose() {
      const result = mark('test', { val: 'a --> b' });
      assert.equal(result, '<!-- loreli:test val="a --&gt; b" -->');
    });

    it('encodes all special chars in a single value', function encodesAll() {
      const result = mark('test', { val: '"A" & <B> --> C' });
      assert.equal(result, '<!-- loreli:test val="&quot;A&quot; &amp; &lt;B&gt; --&gt; C" -->');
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

    it('detects markers with encoded values', function encodedValues() {
      const marker = mark('parent', { objective: 'Fix the "login" bug' });
      assert.equal(has(marker, 'parent'), true);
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

    it('decodes double quotes in values', function decodesQuotes() {
      const body = '<!-- loreli:parent objective="Fix the &quot;login&quot; bug" -->';
      const result = parse(body, 'parent');
      assert.deepEqual(result, { objective: 'Fix the "login" bug' });
    });

    it('decodes ampersands in values', function decodesAmpersands() {
      const body = '<!-- loreli:test val="A &amp; B" -->';
      const result = parse(body, 'test');
      assert.deepEqual(result, { val: 'A & B' });
    });

    it('decodes angle brackets in values', function decodesAngleBrackets() {
      const body = '<!-- loreli:test val="&lt;script&gt;" -->';
      const result = parse(body, 'test');
      assert.deepEqual(result, { val: '<script>' });
    });

    it('roundtrips encoded values through mark then parse', function roundtrip() {
      const original = { objective: 'Fix the "login" bug & redirect --> home' };
      const marked = mark('parent', original);
      const parsed = parse(marked, 'parent');
      assert.deepEqual(parsed, original);
    });

    it('roundtrips all entity types in a single value', function roundtripAll() {
      const original = { val: '"A" & <B> --> C' };
      const marked = mark('test', original);
      const parsed = parse(marked, 'test');
      assert.deepEqual(parsed, original);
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

  describe('#stripLast', function stripLastMethod() {
    it('removes only the last marker when multiple exist', function lastOnly() {
      const sig = '\n<!-- loreli:signature -->\n***\n| Agent | Model |';
      const body = `## Content${sig}${sig}`;
      const result = stripLast(body, 'signature');
      assert.ok(result.includes('| Agent | Model |'), 'should retain first signature');
      assert.ok(!result.includes('| Agent | Model |\n\n<!-- loreli:signature'), 'should remove second signature');
    });

    it('returns body unchanged when marker is not found', function unchanged() {
      const body = 'No markers here';
      assert.equal(stripLast(body, 'signature'), body);
    });

    it('behaves like strip when only one marker exists', function singleMarker() {
      const body = 'Content\n<!-- loreli:signature -->\n***\nRemoved';
      assert.equal(stripLast(body, 'signature'), 'Content');
    });

    it('returns body unchanged for null or empty body', function nullBody() {
      assert.equal(stripLast(null, 'signature'), null);
      assert.equal(stripLast('', 'signature'), '');
    });
  });

  describe('#excise', function exciseMethod() {
    it('removes content between paired markers', function removesPaired() {
      const body = 'before\n<!-- loreli:trace agent="x" -->\nblock content\n<!-- loreli:trace-end -->\nafter';
      const result = excise(body, 'trace');
      assert.equal(result, 'before\nafter');
    });

    it('returns body unchanged when start marker is missing', function noStart() {
      const body = 'no markers here';
      assert.equal(excise(body, 'trace'), 'no markers here');
    });

    it('returns body unchanged when end marker is missing', function noEnd() {
      const body = 'before\n<!-- loreli:trace agent="x" -->\norphaned block';
      assert.equal(excise(body, 'trace'), body);
    });

    it('returns null for null body', function nullBody() {
      assert.equal(excise(null, 'trace'), null);
    });

    it('returns empty string for empty body', function emptyBody() {
      assert.equal(excise('', 'trace'), '');
    });

    it('returns undefined for undefined body', function undefinedBody() {
      assert.equal(excise(undefined, 'trace'), undefined);
    });

    it('handles marker at the very start of body', function atStart() {
      const body = '<!-- loreli:trace -->\nblock\n<!-- loreli:trace-end -->\nafter';
      const result = excise(body, 'trace');
      assert.equal(result, 'after');
    });

    it('handles marker at the very end of body', function atEnd() {
      const body = 'before\n<!-- loreli:trace -->\nblock\n<!-- loreli:trace-end -->';
      const result = excise(body, 'trace');
      assert.equal(result, 'before');
    });

    it('handles body that is entirely a trace block', function entireBody() {
      const body = '<!-- loreli:trace -->\nblock content\n<!-- loreli:trace-end -->';
      const result = excise(body, 'trace');
      assert.equal(result, '');
    });

    it('preserves content on both sides of the block', function preservesSides() {
      const body = 'first line\nsecond line\n<!-- loreli:trace agent="bee-0" -->\n<details>trace</details>\n<!-- loreli:trace-end -->\nthird line\nfourth line';
      const result = excise(body, 'trace');
      assert.equal(result, 'first line\nsecond line\nthird line\nfourth line');
    });

    it('collapses extra blank lines at the join point', function collapsesBlankLines() {
      const body = 'before\n\n\n<!-- loreli:trace -->\nblock\n<!-- loreli:trace-end -->\n\n\nafter';
      const result = excise(body, 'trace');
      assert.equal(result, 'before\nafter');
    });

    it('handles markers with key-value data', function withData() {
      const body = 'text\n<!-- loreli:trace agent="optimus-0" -->\n<details>trace</details>\n<!-- loreli:trace-end -->\nmore';
      const result = excise(body, 'trace');
      assert.equal(result, 'text\nmore');
    });

    it('does not match other marker types', function wrongType() {
      const body = 'text\n<!-- loreli:trace -->\nblock\n<!-- loreli:trace-end -->\nmore';
      assert.equal(excise(body, 'claim'), body);
    });
  });
});
