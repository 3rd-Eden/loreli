/**
 * Tests for the knowledge capture engine (loreli/knowledge).
 *
 * classify() and classifyRefs() tests use a mock backend.
 * Hub-dependent tests use fake Hub objects.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify, extractRefs, classifyRefs, patterns, objective } from '../src/index.js';
import { mark } from 'loreli/marker';

/**
 * Create a mock backend that returns a canned JSON string.
 *
 * @param {string} json - JSON string the mock oneshot returns.
 * @returns {{backends: object, calls: Array<{prompt: string}>}}
 */
function mock(json) {
  const calls = [];
  const backends = {
    async oneshot(prompt, opts) {
      calls.push({ prompt, opts });
      return json;
    }
  };
  return { backends, calls };
}

describe('loreli/knowledge', function loreliKnowledge() {
  describe('#classify', function classifyMethod() {
    it('classifies naming feedback', async function namingFeedback() {
      const { backends } = mock('{"category":"naming","reasoning":"naming conventions","confidence":0.85}');
      const result = await classify('The naming convention here does not follow camelCase standards', { backends });
      assert.equal(result.category, 'naming');
      assert.ok(result.confidence > 0);
    });

    it('classifies architecture feedback', async function architectureFeedback() {
      const { backends } = mock('{"category":"architecture","reasoning":"module structure","confidence":0.9}');
      const result = await classify('This module structure should be refactored into a separate package', { backends });
      assert.equal(result.category, 'architecture');
      assert.ok(result.confidence > 0);
    });

    it('classifies testing feedback', async function testingFeedback() {
      const { backends } = mock('{"category":"testing","reasoning":"test coverage","confidence":0.88}');
      const result = await classify('Missing test coverage for edge cases, need more assertions', { backends });
      assert.equal(result.category, 'testing');
      assert.ok(result.confidence > 0);
    });

    it('classifies documentation feedback', async function documentationFeedback() {
      const { backends } = mock('{"category":"documentation","reasoning":"README missing","confidence":0.92}');
      const result = await classify('The README needs to document this new API endpoint', { backends });
      assert.equal(result.category, 'documentation');
      assert.ok(result.confidence > 0);
    });

    it('classifies performance feedback', async function performanceFeedback() {
      const { backends } = mock('{"category":"performance","reasoning":"slow query","confidence":0.87}');
      const result = await classify('This query is slow and could use caching to optimize performance', { backends });
      assert.equal(result.category, 'performance');
      assert.ok(result.confidence > 0);
    });

    it('classifies security feedback', async function securityFeedback() {
      const { backends } = mock('{"category":"security","reasoning":"hardcoded token","confidence":0.95}');
      const result = await classify('Hardcoded token found, this is a security vulnerability', { backends });
      assert.equal(result.category, 'security');
      assert.ok(result.confidence > 0);
    });

    it('propagates confidence from LLM', async function propagatesConfidence() {
      const { backends } = mock('{"category":"naming","reasoning":"test","confidence":0.45}');
      const result = await classify('some feedback', { backends });
      assert.equal(result.confidence, 0.45);
    });

    it('defaults confidence to 0.8 when LLM omits it', async function defaultsConfidence() {
      const { backends } = mock('{"category":"naming","reasoning":"test"}');
      const result = await classify('some feedback', { backends });
      assert.equal(result.confidence, 0.8);
    });

    it('throws when no backends provided', async function throwsNoBackends() {
      await assert.rejects(
        () => classify('feedback text'),
        { message: /requires.*backends/ }
      );
    });
  });

  describe('#extractRefs', function extractRefsMethod() {
    it('extracts unique #N references from comment bodies', function extractsRefs() {
      const comments = [
        { body: 'See #10 for context', author: 'alice' },
        { body: 'We need #10 merged. Also #11.', author: 'bob' },
        { body: 'Related to #11', author: 'carol' }
      ];
      const result = extractRefs(comments);
      assert.deepEqual(result.sort((a, b) => a - b), [10, 11]);
    });

    it('returns empty array for comments with no refs', function noRefs() {
      const comments = [{ body: 'No refs here', author: 'alice' }];
      assert.deepEqual(extractRefs(comments), []);
    });

    it('handles empty comments array', function emptyComments() {
      assert.deepEqual(extractRefs([]), []);
    });
  });

  describe('#classifyRefs', function classifyRefsMethod() {
    it('classifies blockers and references via LLM', async function blockerSignals() {
      const { backends } = mock('{"blockers":[10],"references":[11]}');
      const comments = [
        { body: 'We need #10 merged before we can start', author: 'alice' },
        { body: 'See #11 for prior art', author: 'bob' }
      ];
      const result = await classifyRefs(comments, [10, 11], { backends });
      assert.deepEqual(result.blockers, [10]);
      assert.deepEqual(result.references, [11]);
    });

    it('returns all as references when no blockers', async function noBlockers() {
      const { backends } = mock('{"blockers":[],"references":[5,6]}');
      const comments = [{ body: 'See #5 and #6 for background', author: 'alice' }];
      const result = await classifyRefs(comments, [5, 6], { backends });
      assert.deepEqual(result.blockers, []);
      assert.deepEqual(result.references, [5, 6]);
    });

    it('returns empty for no refs without calling backend', async function noRefs() {
      let called = false;
      const backends = { async oneshot() { called = true; return '{}'; } };
      const result = await classifyRefs([{ body: 'text', author: 'a' }], [], { backends });
      assert.deepEqual(result.blockers, []);
      assert.deepEqual(result.references, []);
      assert.equal(called, false, 'should not call backend for empty refs');
    });

    it('passes refs in vars to template', async function passesRefs() {
      const { backends, calls } = mock('{"blockers":[42],"references":[]}');
      const comments = [{ body: 'Blocked by #42', author: 'alice' }];
      await classifyRefs(comments, [42], { backends });
      assert.ok(calls[0].prompt.includes('#42'),
        'prompt should contain the formatted ref string');
    });

    it('throws when no backends provided', async function throwsNoBackends() {
      await assert.rejects(
        () => classifyRefs([{ body: 'blocked by #10', author: 'a' }], [10]),
        { message: /requires.*backends/ }
      );
    });
  });

  describe('#patterns', function patternsMethod() {
    it('returns empty array when hub has no feedback', async function emptyPatterns() {
      const fakeHub = {
        searchIssues: async () => [],
        comments: async () => [],
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discussions: async () => []
      };
      const result = await patterns(fakeHub, 'owner/repo');
      assert.ok(Array.isArray(result));
      assert.equal(result.length, 0);
    });

    it('includes discussion feedback markers alongside PR markers', async function discussionPatterns() {
      const feedbackMarker = mark('feedback', { category: 'testing', confidence: '0.67', provider: 'openai', source: 'plan' });
      const prFeedback = mark('feedback', { category: 'testing', confidence: '0.50', provider: 'anthropic', source: 'pr' });

      const fakeHub = {
        searchIssues: async () => [
          { type: 'pr', number: 1 },
          { type: 'pr', number: 2 },
          { type: 'pr', number: 3 }
        ],
        comments: async (_repo, num) => {
          return [{ body: `${prFeedback}\nSome review text for PR #${num}` }];
        },
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discussions: async () => [
          { id: 'D_10', number: 10, closed: false },
          { id: 'D_11', number: 11, closed: false }
        ],
        discussionComments: async () => [
          { body: `${feedbackMarker}\nPlan needs better tests` }
        ]
      };

      const result = await patterns(fakeHub, 'owner/repo', { threshold: 3 });
      assert.ok(result.length > 0, 'should detect the testing pattern');

      const testing = result.find(function isTest(p) { return p.category === 'testing'; });
      assert.ok(testing, 'testing pattern should exist');
      assert.equal(testing.count, 5, 'should count 3 PR + 2 discussion items');

      const prRefs = testing.refs.filter(function isPr(r) { return r.type === 'pr'; });
      const discRefs = testing.refs.filter(function isDisc(r) { return r.type === 'discussion'; });
      assert.equal(prRefs.length, 3, 'should have 3 PR refs');
      assert.equal(discRefs.length, 2, 'should have 2 discussion refs');

      for (const r of prRefs) {
        assert.ok(r.ref, 'PR ref should have a ref field');
        assert.equal(r.type, 'pr');
      }
      for (const r of discRefs) {
        assert.ok(r.ref, 'discussion ref should have a ref field');
        assert.equal(r.type, 'discussion');
      }
    });

    it('preserves source attribute from discussion markers', async function sourceAttribute() {
      const planMarker = mark('feedback', { category: 'naming', confidence: '0.80', provider: 'openai', source: 'plan' });

      const fakeHub = {
        searchIssues: async () => [],
        comments: async () => [],
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discussions: async () => [
          { id: 'D_1', number: 1, closed: false },
          { id: 'D_2', number: 2, closed: false },
          { id: 'D_3', number: 3, closed: false },
          { id: 'D_4', number: 4, closed: false },
          { id: 'D_5', number: 5, closed: false }
        ],
        discussionComments: async () => [
          { body: `${planMarker}\nBad naming` }
        ]
      };

      const result = await patterns(fakeHub, 'owner/repo', { threshold: 5 });
      assert.ok(result.length > 0, 'should detect naming pattern from discussions alone');

      const naming = result.find(function isNaming(p) { return p.category === 'naming'; });
      assert.ok(naming, 'naming pattern should exist');
      assert.equal(naming.count, 5);
      assert.ok(naming.refs.every(function isDisc(r) { return r.type === 'discussion'; }), 'all refs should be discussions');
    });
  });

  describe('#objective', function objectiveMethod() {
    it('embeds a loreli:feedback marker with the category', function embedsMarker() {
      const pattern = {
        category: 'naming',
        count: 5,
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Use camelCase', provider: 'openai' }
        ]
      };
      const result = objective(pattern);
      assert.ok(result.includes('loreli:feedback'), 'should contain loreli:feedback marker');
      assert.ok(result.includes('category="naming"'), 'marker should include category');
    });

    it('suggests action prompt file for PR-dominated feedback', function actionTarget() {
      const pattern = {
        category: 'naming',
        count: 5,
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Use camelCase', provider: 'openai' },
          { ref: '11', type: 'pr', excerpt: 'Bad names', provider: 'openai' },
          { ref: '12', type: 'pr', excerpt: 'Rename', provider: 'openai' }
        ]
      };
      const result = objective(pattern);
      assert.ok(result.includes('.loreli/action.md'), 'should suggest action prompt for PR-dominated refs');
    });

    it('suggests planner prompt file for discussion-dominated feedback', function plannerTarget() {
      const pattern = {
        category: 'testing',
        count: 5,
        refs: [
          { ref: '100', type: 'discussion', excerpt: 'Needs TDD', provider: 'openai' },
          { ref: '101', type: 'discussion', excerpt: 'Missing tests', provider: 'openai' },
          { ref: '102', type: 'discussion', excerpt: 'No coverage', provider: 'openai' }
        ]
      };
      const result = objective(pattern);
      assert.ok(result.includes('.loreli/planner.md'), 'should suggest planner prompt for discussion-dominated refs');
    });

    it('suggests AGENTS.md for evenly mixed sources', function agentsTarget() {
      const pattern = {
        category: 'documentation',
        count: 4,
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Needs docs', provider: 'openai' },
          { ref: '11', type: 'pr', excerpt: 'No README', provider: 'openai' },
          { ref: '100', type: 'discussion', excerpt: 'Plan lacks docs', provider: 'openai' },
          { ref: '101', type: 'discussion', excerpt: 'Missing docs', provider: 'openai' }
        ]
      };
      const result = objective(pattern);
      assert.ok(result.includes('AGENTS.md'), 'should suggest AGENTS.md for evenly mixed sources');
    });

    it('formats PR and discussion refs correctly', function refFormatting() {
      const pattern = {
        category: 'architecture',
        count: 3,
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Refactor module', provider: 'openai' },
          { ref: '100', type: 'discussion', excerpt: 'Plan misses arch', provider: 'openai' }
        ]
      };
      const result = objective(pattern);
      assert.ok(result.includes('- PR #10:'), 'should format PR refs with PR prefix');
      assert.ok(result.includes('- Discussion #100:'), 'should format discussion refs with Discussion prefix');
    });

    it('truncates refs to 10 items', function truncatesRefs() {
      const refs = Array.from({ length: 15 }, function gen(_, i) {
        return { ref: String(i), type: 'pr', excerpt: `Item ${i}`, provider: 'openai' };
      });
      const pattern = { category: 'naming', count: 15, refs };
      const result = objective(pattern);
      const lines = result.split('\n').filter(function isRef(l) { return l.startsWith('- PR #'); });
      assert.equal(lines.length, 10, 'should include at most 10 refs');
    });

    it('includes category and count in output', function includesMetadata() {
      const pattern = {
        category: 'security',
        count: 7,
        refs: [{ ref: '1', type: 'pr', excerpt: 'test', provider: 'openai' }]
      };
      const result = objective(pattern);
      assert.ok(result.includes('Category: security'), 'should include category');
      assert.ok(result.includes('7 times'), 'should include count');
    });
  });
});
