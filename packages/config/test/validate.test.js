/**
 * Tests for the input validation module (loreli/config validate).
 *
 * Exercises all validators with valid, invalid, and edge-case inputs.
 * Mirrors claude-code-teams-mcp's stress test patterns: empty strings,
 * special characters, long names, unicode, reserved words.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/index.js';

describe('loreli/config validate', function configValidate() {
  describe('#repo', function repoValidator() {
    it('accepts valid owner/name format', function validRepo() {
      assert.equal(check.repo('owner/repo'), 'owner/repo');
    });

    it('accepts repos with dots and hyphens', function dotsHyphens() {
      assert.equal(check.repo('my-org/my.repo'), 'my-org/my.repo');
    });

    it('accepts repos with underscores', function underscores() {
      assert.equal(check.repo('my_org/my_repo'), 'my_org/my_repo');
    });

    it('rejects empty string', function emptyString() {
      assert.throws(() => check.repo(''), { message: /required/ });
    });

    it('rejects null', function nullInput() {
      assert.throws(() => check.repo(null), { message: /required/ });
    });

    it('rejects undefined', function undefinedInput() {
      assert.throws(() => check.repo(undefined), { message: /required/ });
    });

    it('rejects repo without slash', function noSlash() {
      assert.throws(() => check.repo('justarepo'), { message: /owner\/name/ });
    });

    it('rejects repo with spaces', function spaces() {
      assert.throws(() => check.repo('my org/repo'), { message: /owner\/name/ });
    });

    it('rejects repo with multiple slashes', function multiSlash() {
      assert.throws(() => check.repo('a/b/c'), { message: /owner\/name/ });
    });

    it('rejects repo with special characters', function specialChars() {
      assert.throws(() => check.repo('owner/repo@v1'), { message: /owner\/name/ });
    });
  });

  describe('#name', function nameValidator() {
    it('accepts valid alphanumeric name', function validName() {
      assert.equal(check.name('optimus-0'), 'optimus-0');
    });

    it('accepts name with underscores', function underscores() {
      assert.equal(check.name('my_agent'), 'my_agent');
    });

    it('accepts name with only numbers', function numbers() {
      assert.equal(check.name('12345'), '12345');
    });

    it('rejects empty string', function emptyString() {
      assert.throws(() => check.name(''), { message: /required/ });
    });

    it('rejects null', function nullInput() {
      assert.throws(() => check.name(null), { message: /required/ });
    });

    it('rejects name with spaces', function spaces() {
      assert.throws(() => check.name('my agent'), { message: /letters, numbers/ });
    });

    it('rejects name with special characters', function specialChars() {
      assert.throws(() => check.name('test!@#$%'), { message: /letters, numbers/ });
    });

    it('rejects name with dots', function dots() {
      assert.throws(() => check.name('test.name'), { message: /letters, numbers/ });
    });

    it('rejects name with unicode', function unicode() {
      assert.throws(() => check.name('test-\u{1F680}'), { message: /letters, numbers/ });
    });

    it('rejects name longer than 64 chars', function longName() {
      assert.throws(() => check.name('a'.repeat(65)), { message: /too long/ });
    });

    it('accepts name exactly 64 chars', function exactLength() {
      const name = 'a'.repeat(64);
      assert.equal(check.name(name), name);
    });
  });

  describe('#role', function roleValidator() {
    it('accepts planner', function planner() {
      assert.equal(check.role('planner'), 'planner');
    });

    it('accepts action', function action() {
      assert.equal(check.role('action'), 'action');
    });

    it('accepts reviewer', function reviewer() {
      assert.equal(check.role('reviewer'), 'reviewer');
    });

    it('rejects unknown role', function unknownRole() {
      assert.throws(() => check.role('admin'), { message: /Invalid role/ });
    });

    it('rejects empty string', function emptyString() {
      assert.throws(() => check.role(''), { message: /required/ });
    });

    it('rejects null', function nullInput() {
      assert.throws(() => check.role(null), { message: /required/ });
    });
  });

  describe('#theme', function themeValidator() {
    const ALL = ['transformers', 'pokemon', 'marvel', 'digimon', 'starwars', 'lotr', 'dragonball', 'avatar', 'zelda'];

    for (const t of ALL) {
      it(`accepts ${t}`, function acceptsTheme() {
        assert.equal(check.theme(t), t);
      });
    }

    it('rejects unknown theme', function unknownTheme() {
      assert.throws(() => check.theme('naruto'), { message: /Invalid theme/ });
    });

    it('rejects empty string', function emptyString() {
      assert.throws(() => check.theme(''), { message: /required/ });
    });

    it('accepts an array of valid themes', function acceptsArray() {
      const input = ['transformers', 'pokemon', 'marvel'];
      assert.deepEqual(check.theme(input), input);
    });

    it('accepts a single-element array', function singleElementArray() {
      assert.deepEqual(check.theme(['zelda']), ['zelda']);
    });

    it('rejects an empty array', function emptyArray() {
      assert.throws(() => check.theme([]), { message: /must not be empty/ });
    });

    it('rejects an array containing an invalid theme', function invalidInArray() {
      assert.throws(() => check.theme(['transformers', 'naruto']), { message: /Invalid theme/ });
    });

    it('rejects null', function nullInput() {
      assert.throws(() => check.theme(null), { message: /required/ });
    });

    it('rejects undefined', function undefinedInput() {
      assert.throws(() => check.theme(undefined), { message: /required/ });
    });
  });

  describe('#provider', function providerValidator() {
    it('accepts openai', function openai() {
      assert.equal(check.provider('openai'), 'openai');
    });

    it('accepts anthropic', function anthropic() {
      assert.equal(check.provider('anthropic'), 'anthropic');
    });

    it('accepts cursor-openai', function cursorOpenai() {
      assert.equal(check.provider('cursor-openai'), 'cursor-openai');
    });

    it('accepts cursor-anthropic', function cursorAnthropic() {
      assert.equal(check.provider('cursor-anthropic'), 'cursor-anthropic');
    });

    it('rejects legacy multi provider', function legacyMulti() {
      assert.throws(() => check.provider('multi'), { message: /Invalid provider/ });
    });

    it('rejects unknown provider', function unknownProvider() {
      assert.throws(() => check.provider('google'), { message: /Invalid provider/ });
    });

    it('rejects empty string', function emptyString() {
      assert.throws(() => check.provider(''), { message: /required/ });
    });
  });

  describe('#positive', function positiveValidator() {
    it('accepts positive integer', function positiveInt() {
      assert.equal(check.positive(42, 'PR number'), 42);
    });

    it('accepts positive float', function positiveFloat() {
      assert.equal(check.positive(3.14, 'timeout'), 3.14);
    });

    it('rejects zero', function zero() {
      assert.throws(() => check.positive(0, 'count'), { message: /positive number/ });
    });

    it('rejects negative number', function negative() {
      assert.throws(() => check.positive(-1, 'count'), { message: /positive number/ });
    });

    it('rejects NaN', function nan() {
      assert.throws(() => check.positive(NaN, 'count'), { message: /positive number/ });
    });

    it('rejects Infinity', function infinity() {
      assert.throws(() => check.positive(Infinity, 'count'), { message: /positive number/ });
    });

    it('rejects string', function string() {
      assert.throws(() => check.positive('42', 'count'), { message: /positive number/ });
    });
  });
});
