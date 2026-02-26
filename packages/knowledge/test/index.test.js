/**
 * Tests for the knowledge capture engine (loreli/knowledge).
 *
 * classify() and classifyRefs() tests use a mock backend.
 * Hub-dependent tests use fake Hub objects.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify, extractRefs, classifyRefs, patterns, propose, apply } from '../src/index.js';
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

  describe('#propose', function proposeMethod() {
    it('requires hub parameter', async function requiresHub() {
      await assert.rejects(
        async () => propose(null, 'owner/repo', { fingerprint: 'abc', category: 'naming', count: 5, providers: {}, refs: [] }),
        'should reject without hub'
      );
    });

    it('suggests action prompt target when PR feedback dominates', async function actionTarget() {
      let createdBody = '';
      const fakeHub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discuss: async (_repo, opts) => { createdBody = opts.body; return { number: 1, id: 'D_1', url: 'http://test/1' }; }
      };

      const pattern = {
        fingerprint: 'abc123',
        category: 'naming',
        count: 5,
        providers: { openai: 3, anthropic: 2 },
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Use camelCase', provider: 'openai' },
          { ref: '11', type: 'pr', excerpt: 'Naming is wrong', provider: 'openai' },
          { ref: '12', type: 'pr', excerpt: 'Convention violated', provider: 'openai' },
          { ref: '13', type: 'pr', excerpt: 'Fix names', provider: 'anthropic' },
          { ref: '14', type: 'pr', excerpt: 'Rename this', provider: 'anthropic' }
        ]
      };

      await propose(fakeHub, 'owner/repo', pattern);

      assert.ok(createdBody.includes('- [x] Action prompt'), 'action prompt should be pre-checked for PR-dominated feedback');
      assert.ok(createdBody.includes('- [ ] AGENTS.md'), 'AGENTS.md should be unchecked');
      assert.ok(createdBody.includes('- [ ] Planner prompt'), 'planner prompt should be unchecked');
    });

    it('suggests planner prompt target when discussion feedback dominates', async function plannerTarget() {
      let createdBody = '';
      const fakeHub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discuss: async (_repo, opts) => { createdBody = opts.body; return { number: 2, id: 'D_2', url: 'http://test/2' }; }
      };

      const pattern = {
        fingerprint: 'def456',
        category: 'testing',
        count: 5,
        providers: { openai: 5 },
        refs: [
          { ref: '100', type: 'discussion', excerpt: 'Needs TDD', provider: 'openai' },
          { ref: '101', type: 'discussion', excerpt: 'Missing tests', provider: 'openai' },
          { ref: '102', type: 'discussion', excerpt: 'No coverage', provider: 'openai' },
          { ref: '103', type: 'discussion', excerpt: 'Test first', provider: 'openai' },
          { ref: '104', type: 'discussion', excerpt: 'Add tests', provider: 'openai' }
        ]
      };

      await propose(fakeHub, 'owner/repo', pattern);

      assert.ok(createdBody.includes('- [x] Planner prompt'), 'planner prompt should be pre-checked for discussion-dominated feedback');
      assert.ok(createdBody.includes('- [ ] Action prompt'), 'action prompt should be unchecked');
    });

    it('formats mixed PR and discussion refs correctly', async function mixedRefs() {
      let createdBody = '';
      const fakeHub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discuss: async (_repo, opts) => { createdBody = opts.body; return { number: 3, id: 'D_3', url: 'http://test/3' }; }
      };

      const pattern = {
        fingerprint: 'ghi789',
        category: 'architecture',
        count: 5,
        providers: { openai: 5 },
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Refactor module', provider: 'openai' },
          { ref: '11', type: 'pr', excerpt: 'Bad structure', provider: 'openai' },
          { ref: '100', type: 'discussion', excerpt: 'Plan misses arch', provider: 'openai' },
          { ref: '101', type: 'discussion', excerpt: 'No diagram', provider: 'openai' },
          { ref: '102', type: 'discussion', excerpt: 'Missing design', provider: 'openai' }
        ]
      };

      await propose(fakeHub, 'owner/repo', pattern);

      assert.ok(createdBody.includes('PR #10:'), 'should format PR refs with PR prefix');
      assert.ok(createdBody.includes('Discussion #100:'), 'should format discussion refs with Discussion prefix');
      assert.ok(createdBody.includes('5 reviews'), 'header should say "reviews" not "PRs"');
    });

    it('includes closing instructions in Decision section', async function closingInstructions() {
      let createdBody = '';
      const fakeHub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discuss: async (_repo, opts) => { createdBody = opts.body; return { number: 4, id: 'D_4', url: 'http://test/4' }; }
      };

      const pattern = {
        fingerprint: 'jkl012',
        category: 'testing',
        count: 5,
        providers: { openai: 5 },
        refs: [
          { ref: '1', type: 'pr', excerpt: 'test', provider: 'openai' },
          { ref: '2', type: 'pr', excerpt: 'test', provider: 'openai' },
          { ref: '3', type: 'pr', excerpt: 'test', provider: 'openai' },
          { ref: '4', type: 'pr', excerpt: 'test', provider: 'openai' },
          { ref: '5', type: 'pr', excerpt: 'test', provider: 'openai' }
        ]
      };

      await propose(fakeHub, 'owner/repo', pattern);

      assert.ok(createdBody.includes('close this discussion'), 'should instruct humans to close the discussion');
      assert.ok(createdBody.includes('Check **one** option'), 'should instruct humans to check one option');
    });

    it('suggests AGENTS.md for evenly mixed feedback sources', async function agentsTarget() {
      let createdBody = '';
      const fakeHub = {
        category: async () => ({ id: 'cat-1', repositoryId: 'repo-1' }),
        discuss: async (_repo, opts) => { createdBody = opts.body; return { number: 5, id: 'D_5', url: 'http://test/5' }; }
      };

      const pattern = {
        fingerprint: 'mno345',
        category: 'documentation',
        count: 4,
        providers: { openai: 4 },
        refs: [
          { ref: '10', type: 'pr', excerpt: 'Needs docs', provider: 'openai' },
          { ref: '11', type: 'pr', excerpt: 'No README', provider: 'openai' },
          { ref: '100', type: 'discussion', excerpt: 'Plan lacks docs', provider: 'openai' },
          { ref: '101', type: 'discussion', excerpt: 'Missing docs', provider: 'openai' }
        ]
      };

      await propose(fakeHub, 'owner/repo', pattern);

      assert.ok(createdBody.includes('- [x] AGENTS.md'), 'AGENTS.md should be pre-checked for evenly mixed sources');
    });
  });

  describe('#apply', function applyMethod() {
    it('requires hub parameter', async function requiresHub() {
      await assert.rejects(
        async () => apply(null, 'owner/repo', { summary: 'test', discussion: 1, body: 'test' }),
        'should reject without hub'
      );
    });

    it('extracts checked target from promotion body and includes file path in target section', async function targetExtraction() {
      let createdIssue = null;
      const fakeHub = {
        open: async (_repo, opts) => { createdIssue = opts; return { number: 42, url: 'http://test/42' }; }
      };

      const promotionBody = [
        '## Proposed Promotion',
        '',
        'Select the promotion target:',
        '',
        '- [ ] AGENTS.md -- universal coding convention',
        '- [ ] Planner prompt -- planning standards (.loreli/planner.md)',
        '- [ ] Reviewer prompt -- review criteria (.loreli/review.md)',
        '- [x] Action prompt -- implementation guidance (.loreli/action.md)',
        '- [ ] Risk prompt -- risk assessment criteria (.loreli/risk.md)',
        '',
        '## Decision',
        '',
        '- [x] Approve -- apply this as a standard',
        '- [ ] Reject -- this is a preference, not a standard'
      ].join('\n');

      await apply(fakeHub, 'owner/repo', {
        summary: 'naming feedback pattern',
        discussion: 99,
        body: promotionBody
      });

      assert.ok(createdIssue, 'an issue should have been created');
      assert.ok(createdIssue.body.includes('**Target file**: `.loreli/action.md`'), 'issue body should include the target file in a dedicated Target section');
    });

    it('defaults to AGENTS.md when no target checkbox is checked', async function defaultTarget() {
      let createdIssue = null;
      const fakeHub = {
        open: async (_repo, opts) => { createdIssue = opts; return { number: 43, url: 'http://test/43' }; }
      };

      const promotionBody = [
        '## Proposed Promotion',
        '',
        '- [ ] AGENTS.md -- universal coding convention',
        '- [ ] Action prompt -- implementation guidance (.loreli/action.md)',
        '',
        '## Decision',
        '',
        '- [x] Approve'
      ].join('\n');

      await apply(fakeHub, 'owner/repo', {
        summary: 'testing pattern',
        discussion: 100,
        body: promotionBody
      });

      assert.ok(createdIssue, 'an issue should have been created');
      assert.ok(createdIssue.body.includes('**Target file**: `AGENTS.md`'), 'should default to AGENTS.md in the target section');
    });

    it('extracts planner prompt target correctly', async function plannerTarget() {
      let createdIssue = null;
      const fakeHub = {
        open: async (_repo, opts) => { createdIssue = opts; return { number: 44, url: 'http://test/44' }; }
      };

      const promotionBody = [
        '- [ ] AGENTS.md -- universal coding convention',
        '- [x] Planner prompt -- planning standards (.loreli/planner.md)',
        '- [ ] Action prompt -- implementation guidance (.loreli/action.md)'
      ].join('\n');

      await apply(fakeHub, 'owner/repo', {
        summary: 'architecture pattern',
        discussion: 101,
        body: promotionBody
      });

      assert.ok(createdIssue.body.includes('**Target file**: `.loreli/planner.md`'), 'should extract planner prompt file path');
    });
  });
});
