import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { format, tokens, escape } from '../src/trace.js';
import { has, excise } from 'loreli/marker';

describe('loreli/agent/trace', function loreliAgentTrace() {
  describe('#tokens', function tokensMethod() {
    it('returns null for empty input', function emptyInput() {
      assert.equal(tokens(''), null);
      assert.equal(tokens(null), null);
      assert.equal(tokens(undefined), null);
    });

    it('parses codex single-number format', function codexSingle() {
      const text = 'some output\ntokens used\n12345\ndone';
      const result = tokens(text);
      assert.deepEqual(result, { input: 0, output: 12345 });
    });

    it('parses codex format with commas', function codexCommas() {
      const text = 'tokens used\n1,234,567';
      const result = tokens(text);
      assert.deepEqual(result, { input: 0, output: 1234567 });
    });

    it('parses codex split input/output format', function codexSplit() {
      const text = 'summary\ninput: 5,000 tokens, output: 1,500 tokens\ndone';
      const result = tokens(text);
      assert.deepEqual(result, { input: 5000, output: 1500 });
    });

    it('parses claude total tokens format', function claudeTotal() {
      const text = 'Total tokens: input=12,345 output=3,456';
      const result = tokens(text);
      assert.deepEqual(result, { input: 12345, output: 3456 });
    });

    it('returns null for unrecognized output', function noMatch() {
      const text = 'cursor-agent output with no token info';
      assert.equal(tokens(text), null);
    });

    it('is case insensitive', function caseInsensitive() {
      const text = 'TOKENS USED\n999';
      const result = tokens(text);
      assert.deepEqual(result, { input: 0, output: 999 });
    });
  });

  describe('#escape', function escapeMethod() {
    it('returns empty string for falsy input', function falsyInput() {
      assert.equal(escape(''), '');
      assert.equal(escape(null), '');
      assert.equal(escape(undefined), '');
    });

    it('strips loreli marker comments', function stripsMarkers() {
      const text = 'before<!-- loreli:trace agent="x" -->after';
      assert.equal(escape(text), 'beforeafter');
    });

    it('strips null bytes and control characters', function stripsControl() {
      const text = 'hello\x00world\x01\x02\x03end';
      assert.equal(escape(text), 'helloworldend');
    });

    it('preserves newlines and tabs', function preservesWhitespace() {
      const text = 'line1\nline2\ttab';
      assert.equal(escape(text), 'line1\nline2\ttab');
    });

    it('strips multiple marker comments', function multipleMarkers() {
      const text = '<!-- loreli:trace -->content<!-- loreli:trace-end -->';
      assert.equal(escape(text), 'content');
    });
  });

  describe('#format', function formatMethod() {
    it('returns empty string when no data provided', function noData() {
      assert.equal(format('bee-0'), '');
      assert.equal(format('bee-0', {}), '');
    });

    it('wraps output in trace markers', function hasMarkers() {
      const result = format('bee-0', { reasoning: 'test approach' });
      assert.ok(has(result, 'trace'), 'should contain trace marker');
      assert.ok(result.includes('<!-- loreli:trace-end -->'), 'should contain end marker');
    });

    it('includes agent name in summary', function agentName() {
      const result = format('optimus-0', { reasoning: 'did things' });
      assert.ok(result.includes('Agent Trace (optimus-0)'));
    });

    it('includes reasoning section', function reasoning() {
      const result = format('bee-0', { reasoning: 'I chose approach A because...' });
      assert.ok(result.includes('### Reasoning'));
      assert.ok(result.includes('I chose approach A because...'));
    });

    it('includes output in fenced code block', function outputFenced() {
      const result = format('bee-0', { output: 'hello world' });
      assert.ok(result.includes('### Output'));
      assert.ok(result.includes('```'));
      assert.ok(result.includes('hello world'));
    });

    it('uses dynamic backtick fencing for output with backticks', function dynamicFence() {
      const output = 'some code with ``` backticks';
      const result = format('bee-0', { output });
      assert.ok(result.includes('````'), 'should use 4+ backticks when output has triple backticks');
    });

    it('includes usage table', function usageTable() {
      const result = format('bee-0', {
        reasoning: 'test',
        usage: { input: 12345, output: 3456 }
      });
      assert.ok(result.includes('### Usage'));
      assert.ok(result.includes('Input tokens'));
      assert.ok(result.includes('Output tokens'));
      assert.ok(result.includes('12,345'));
      assert.ok(result.includes('3,456'));
    });

    it('includes model in usage table', function modelInUsage() {
      const result = format('bee-0', {
        reasoning: 'test',
        model: 'gpt-5.1-codex'
      });
      assert.ok(result.includes('gpt-5.1-codex'));
    });

    it('includes duration in usage table', function durationInUsage() {
      const result = format('bee-0', {
        reasoning: 'test',
        duration: 272000
      });
      assert.ok(result.includes('4m 32s'));
    });

    it('formats short duration as seconds only', function shortDuration() {
      const result = format('bee-0', {
        reasoning: 'test',
        duration: 15000
      });
      assert.ok(result.includes('15s'));
    });

    it('omits usage section when no usage data', function noUsage() {
      const result = format('bee-0', { reasoning: 'test' });
      assert.ok(!result.includes('### Usage'));
    });

    it('omits output section when output is absent', function noOutput() {
      const result = format('bee-0', { reasoning: 'test' });
      assert.ok(!result.includes('### Output'));
    });

    it('produces a block that can be excised', function excisable() {
      const body = `Closes #42\n\n${format('bee-0', { reasoning: 'approach' })}`;
      const stripped = excise(body, 'trace');
      assert.ok(!stripped.includes('Agent Trace'), 'trace should be removed');
      assert.ok(stripped.includes('Closes #42'), 'non-trace content should remain');
    });

    it('wraps in details/summary tags', function detailsTags() {
      const result = format('bee-0', { reasoning: 'test' });
      assert.ok(result.includes('<details>'));
      assert.ok(result.includes('<summary>'));
      assert.ok(result.includes('</details>'));
    });

    it('escapes loreli markers in output', function escapesOutput() {
      const result = format('bee-0', { output: 'text<!-- loreli:hack -->more' });
      assert.ok(!result.includes('<!-- loreli:hack -->'), 'should strip marker from output');
    });

    it('produces a contiguous markdown table with no blank lines between rows', function contiguousTable() {
      const result = format('bee-0', {
        usage: { input: 500, output: 1000 },
        model: 'gpt-5',
        duration: 120000
      });
      const tableStart = result.indexOf('| Metric | Value |');
      assert.ok(tableStart !== -1, 'should contain table header');
      const detailsEnd = result.indexOf('</details>');
      const tableBlock = result.slice(tableStart, detailsEnd).trim();
      const lines = tableBlock.split('\n');
      for (let i = 0; i < lines.length; i++) {
        assert.ok(lines[i].trim() !== '', `table line ${i} should not be blank: ${JSON.stringify(lines)}`);
      }
    });

    it('includes input tokens row when input is zero', function zeroInput() {
      const result = format('bee-0', {
        usage: { input: 0, output: 12345 }
      });
      assert.ok(result.includes('Input tokens'), 'should show Input tokens row even when value is 0');
      assert.ok(result.includes('0'), 'should show 0 value');
      assert.ok(result.includes('Output tokens'), 'should show Output tokens row');
    });

    it('includes output tokens row when output is zero', function zeroOutput() {
      const result = format('bee-0', {
        usage: { input: 500, output: 0 }
      });
      assert.ok(result.includes('Output tokens'), 'should show Output tokens row even when value is 0');
      assert.ok(result.includes('Input tokens'), 'should show Input tokens row');
    });

    it('handles all sections together', function allSections() {
      const result = format('bee-0', {
        reasoning: 'My approach',
        output: 'terminal output here',
        usage: { input: 100, output: 200 },
        model: 'gpt-5',
        duration: 60000
      });
      assert.ok(result.includes('### Reasoning'));
      assert.ok(result.includes('### Output'));
      assert.ok(result.includes('### Usage'));
      assert.ok(result.includes('My approach'));
      assert.ok(result.includes('terminal output here'));
      assert.ok(result.includes('100'));
      assert.ok(result.includes('200'));
      assert.ok(result.includes('gpt-5'));
      assert.ok(result.includes('1m 0s'));
    });
  });
});
