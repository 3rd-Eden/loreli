/**
 * Tests for loreli/classify — prompt-driven LLM classification.
 *
 * All tests use a mock backend that returns canned JSON strings.
 * No real LLM calls.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../src/index.js';

/**
 * Create a mock backend that captures the prompt and returns a canned response.
 *
 * @param {string} response - The raw string the mock oneshot returns.
 * @returns {{backends: object, calls: Array<{prompt: string, opts: object}>}}
 */
function mock(response) {
  const calls = [];
  const backends = {
    async oneshot(prompt, opts) {
      calls.push({ prompt, opts });
      return response;
    }
  };
  return { backends, calls };
}

describe('loreli/classify', function classifySuite() {
  describe('#classify', function classifyFn() {
    it('loads template by name and sends rendered content to oneshot', async function loadsTemplate() {
      const { backends, calls } = mock('{"category":"working","reasoning":"progressing","confidence":0.9}');

      await classify('pane-state', 'some terminal output', { backends });

      assert.equal(calls.length, 1, 'should call oneshot exactly once');
      assert.ok(calls[0].prompt.includes('some terminal output'),
        'rendered prompt should contain the content');
      assert.ok(calls[0].prompt.includes('working'),
        'rendered prompt should contain pane-state template categories');
    });

    it('injects content via Mustache unescaped', async function injectsContent() {
      const content = 'Error: <html> special & chars "quoted"';
      const { backends, calls } = mock('{"category":"fatal","reasoning":"error","confidence":0.8}');

      await classify('pane-state', content, { backends });

      assert.ok(calls[0].prompt.includes(content),
        'content should be injected unescaped (triple-stache)');
    });

    it('injects extra vars into template', async function injectsVars() {
      const { backends, calls } = mock('{"blockers":[10],"references":[11]}');

      await classify('blocker', 'discussion text', {
        backends,
        vars: { refs: '#10, #11' }
      });

      assert.ok(calls[0].prompt.includes('#10, #11'),
        'extra vars should be rendered into the template');
    });

    it('parses clean JSON response', async function parsesClean() {
      const { backends } = mock('{"category":"fatal","reasoning":"rate limit","confidence":0.9}');

      const result = await classify('pane-state', 'text', { backends });

      assert.deepEqual(result, {
        category: 'fatal',
        reasoning: 'rate limit',
        confidence: 0.9
      });
    });

    it('parses JSON wrapped in markdown fences', async function parsesFenced() {
      const { backends } = mock('```json\n{"category":"fatal","reasoning":"auth","confidence":0.85}\n```');

      const result = await classify('pane-state', 'text', { backends });

      assert.equal(result.category, 'fatal');
      assert.equal(result.confidence, 0.85);
    });

    it('parses JSON with preamble text', async function parsesPreamble() {
      const { backends } = mock('Here is my analysis:\n{"category":"idle","reasoning":"done","confidence":0.7}');

      const result = await classify('pane-state', 'text', { backends });

      assert.equal(result.category, 'idle');
      assert.equal(result.confidence, 0.7);
    });

    it('throws when backends is missing', async function throwsNoBackends() {
      await assert.rejects(
        () => classify('pane-state', 'text', {}),
        { message: /requires.*backends/ }
      );
    });

    it('throws when template not found', async function throwsNoTemplate() {
      const { backends } = mock('{}');

      await assert.rejects(
        () => classify('nonexistent-template', 'text', { backends }),
        function isFileError(err) { return err.code === 'ENOENT' || /template/i.test(err.message); }
      );
    });

    it('throws when oneshot fails', async function throwsOneshotError() {
      const backends = {
        async oneshot() { throw new Error('API timeout'); }
      };

      await assert.rejects(
        () => classify('pane-state', 'text', { backends }),
        { message: /API timeout/ }
      );
    });

    it('throws when response has no JSON', async function throwsNoJson() {
      const { backends } = mock('I cannot classify this text.');

      await assert.rejects(
        () => classify('pane-state', 'text', { backends }),
        { message: /no JSON/ }
      );
    });

    it('resolves model from config', async function resolvesModel() {
      const { backends, calls } = mock('{"category":"working","reasoning":"ok","confidence":0.8}');
      const config = { get(key) { return key === 'classify.model' ? 'sonnet' : undefined; } };

      await classify('pane-state', 'text', { backends, config });

      assert.equal(calls[0].opts.model, 'sonnet');
    });

    it('resolves timeout from config', async function resolvesTimeout() {
      const { backends, calls } = mock('{"category":"working","reasoning":"ok","confidence":0.8}');
      const config = { get(key) { return key === 'classify.timeout' ? 60000 : undefined; } };

      await classify('pane-state', 'text', { backends, config });

      assert.equal(calls[0].opts.timeout, 60000);
    });

    it('pane-state template includes dead as a valid category', async function deadCategory() {
      const { backends, calls } = mock('{"category":"dead","reasoning":"process exited","confidence":0.95}');

      const result = await classify('pane-state', 'Process exited with code 1', { backends });

      assert.equal(result.category, 'dead');
      assert.ok(calls[0].prompt.includes('dead'),
        'pane-state template must include dead as a classifiable state');
    });

    it('renders agent context vars into pane-state template', async function agentContext() {
      const { backends, calls } = mock('{"category":"fatal","reasoning":"wrong model","confidence":0.9,"remedy":null}');

      await classify('pane-state', 'Invalid model name', {
        backends,
        vars: { model: 'gpt-5.1-codex', backend: 'codex', role: 'reviewer' }
      });

      assert.ok(calls[0].prompt.includes('gpt-5.1-codex'),
        'prompt should contain the agent model');
      assert.ok(calls[0].prompt.includes('codex'),
        'prompt should contain the backend name');
      assert.ok(calls[0].prompt.includes('reviewer'),
        'prompt should contain the agent role');
    });

    it('pane-state template includes remedy in expected output', async function remedyOutput() {
      const { backends, calls } = mock('{"category":"option_dialog","reasoning":"dialog","confidence":0.9,"remedy":"Down Enter"}');

      const result = await classify('pane-state', 'Choose model', { backends });

      assert.ok(calls[0].prompt.includes('remedy'),
        'template should mention remedy in the expected output format');
      assert.equal(result.remedy, 'Down Enter');
    });

    it('opts.model overrides config', async function modelOverride() {
      const { backends, calls } = mock('{"category":"working","reasoning":"ok","confidence":0.8}');
      const config = { get(key) { return key === 'classify.model' ? 'sonnet' : undefined; } };

      await classify('pane-state', 'text', { backends, config, model: 'haiku' });

      assert.equal(calls[0].opts.model, 'haiku');
    });
  });
});
