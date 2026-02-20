/**
 * Tests for the knowledge capture engine (loreli/knowledge).
 *
 * classify() tests are pure — no external deps.
 * Hub-dependent tests require GITHUB_TOKEN.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify, patterns, propose, apply } from '../src/index.js';

describe('loreli/knowledge', function loreliKnowledge() {
  describe('#classify', function classifyMethod() {
    it('classifies naming feedback', function namingFeedback() {
      const result = classify('The naming convention here does not follow camelCase standards');
      assert.equal(result.category, 'naming');
      assert.ok(result.confidence > 0, 'should have positive confidence');
    });

    it('classifies architecture feedback', function architectureFeedback() {
      const result = classify('This module structure should be refactored into a separate package');
      assert.equal(result.category, 'architecture');
      assert.ok(result.confidence > 0);
    });

    it('classifies testing feedback', function testingFeedback() {
      const result = classify('Missing test coverage for edge cases, need more assertions');
      assert.equal(result.category, 'testing');
      assert.ok(result.confidence > 0);
    });

    it('classifies documentation feedback', function documentationFeedback() {
      const result = classify('The README needs to document this new API endpoint');
      assert.equal(result.category, 'documentation');
      assert.ok(result.confidence > 0);
    });

    it('classifies performance feedback', function performanceFeedback() {
      const result = classify('This query is slow and could use caching to optimize performance');
      assert.equal(result.category, 'performance');
      assert.ok(result.confidence > 0);
    });

    it('classifies security feedback', function securityFeedback() {
      const result = classify('Hardcoded token found, this is a security vulnerability');
      assert.equal(result.category, 'security');
      assert.ok(result.confidence > 0);
    });

    it('defaults to documentation for unclassifiable text', function defaultCategory() {
      const result = classify('xyz abc 123');
      assert.equal(result.category, 'documentation');
      assert.equal(result.confidence, 0, 'should have zero confidence for no matches');
    });

    it('respects category filter', function filteredCategories() {
      const result = classify('The test coverage needs improvement', { categories: ['testing', 'security'] });
      assert.equal(result.category, 'testing', 'should return only from allowed categories when text matches');
      assert.ok(result.confidence > 0);
    });

    it('handles empty string input', function emptyString() {
      const result = classify('');
      assert.ok(result.category, 'should return a category');
      assert.equal(result.confidence, 0);
    });

    it('caps confidence at 1.0', function confidenceCap() {
      const result = classify('naming convention rename prefix camelCase naming');
      assert.ok(result.confidence <= 1, 'confidence should not exceed 1.0');
    });

    it('handles multi-category text by picking highest', function multiCategory() {
      const result = classify('The test coverage needs improvement and the naming convention should follow camelCase');
      assert.ok(['testing', 'naming'].includes(result.category), 'should pick the dominant category');
      assert.ok(result.confidence > 0);
    });
  });

  describe('#patterns', function patternsMethod() {
    it('returns empty array when hub has no feedback', async function emptyPatterns() {
      const fakeHub = {
        searchIssues: async () => [],
        comments: async () => []
      };
      const result = await patterns(fakeHub, 'owner/repo');
      assert.ok(Array.isArray(result));
      assert.equal(result.length, 0);
    });
  });

  describe('#propose', function proposeMethod() {
    it('requires hub parameter', async function requiresHub() {
      await assert.rejects(
        async () => propose(null, 'owner/repo', { fingerprint: 'abc', category: 'naming', count: 5, providers: {}, refs: [] }),
        'should reject without hub'
      );
    });
  });

  describe('#apply', function applyMethod() {
    it('requires hub parameter', async function requiresHub() {
      await assert.rejects(
        async () => apply(null, 'owner/repo', { summary: 'test', discussion: 1, body: 'test' }),
        'should reject without hub'
      );
    });
  });
});
