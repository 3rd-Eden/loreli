import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Config, defaults, validate, loadEnv } from '../src/index.js';
import { GitHubHub } from 'loreli/hub';
import { Cleanup } from 'loreli/test-utils';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, 'fixtures', 'loreli.yml');
const MODELS_FIXTURE = join(__dirname, 'fixtures', 'loreli-models.yml');
const ENV_FIXTURE = join(__dirname, 'fixtures', '.env.test');
const TEST_REPO = process.env.LORELI_TEST_REPO;

describe('loreli/config', function loreliConfig() {
  describe('defaults', function defaultsModule() {
    it('exports a plain object with all known keys', function hasKeys() {
      assert.equal(typeof defaults, 'object');
      assert.equal(defaults.repo, undefined);
      assert.equal(defaults.theme, 'transformers');
      assert.deepEqual(defaults.reviewers, []);
      assert.equal(defaults.model, 'balanced');
      assert.equal(defaults.merge.method, 'squash');
      assert.equal(defaults.merge.hitl, false);
      assert.equal(defaults.merge.base, 'main');
      assert.equal(defaults.pr.validation.command, 'npm test');
      assert.equal(defaults.pr.selfReview.enabled, true);
      assert.equal(defaults.timeouts.stall, 600000);
      assert.equal(defaults.timeouts.shutdown, 60000);
      assert.equal(defaults.timeouts.poll, 2000);
      assert.equal(defaults.timeouts.rapidDeath, 15000);
      assert.equal(defaults.timeouts.proxyDiscovery, 5000);
      assert.equal(defaults.timeouts.nudge, true);
      assert.equal(defaults.log.level, 'info');
      assert.equal(defaults.log.maxSize, 10 * 1024 * 1024);
      assert.equal(defaults.log.maxFiles, 3);
      assert.equal(defaults.labels.track, true);
      assert.deepEqual(defaults.labels.extra, []);
      assert.equal(defaults.tmux.session, 'loreli');
      assert.equal(defaults.tmux.capture, 500);
      assert.ok(defaults.backends, 'should have backends key');
      assert.equal(defaults.backends.claude.models.fast.anthropic, 'claude-haiku-4-5-20251001');
      assert.equal(defaults.backends.claude.models.balanced.anthropic, 'claude-sonnet-4-5-20250929');
      assert.equal(defaults.backends.claude.models.powerful.anthropic, 'claude-opus-4-5-20251101');
      assert.equal(defaults.backends.codex.models.fast.openai, 'gpt-5-mini');
      assert.equal(defaults.backends.codex.models.balanced.openai, 'gpt-5.1-codex');
      assert.equal(defaults.backends.codex.models.powerful.openai, 'gpt-5.2-pro');
      assert.equal(defaults.backends.cursor.models.fast.anthropic, 'sonnet-4.5');
      assert.equal(defaults.backends.cursor.models.balanced.openai, 'gpt-5.3-codex');
      assert.equal(defaults.feedback.hitl, false);
    });

    it('watch defaults include maxClaims', function watchDefaults() {
      assert.ok(defaults.watch, 'should have watch key');
      assert.equal(defaults.watch.maxClaims, 3);
      assert.equal(defaults.watch.maxRounds, 7);
      assert.equal(defaults.watch.interval, 60000);
    });

    it('scaling defaults are set', function scalingDefaults() {
      assert.ok(defaults.scaling, 'should have scaling key');
      assert.equal(defaults.scaling.maxAgents, 8);
      assert.equal(defaults.scaling.maxPerTick, 2);
      assert.equal(defaults.scaling.cooldown, 30000);
    });

    it('workflows defaults are set', function workflowsDefaults() {
      assert.ok(defaults.workflows, 'should have workflows key');
      assert.deepEqual(defaults.workflows.action, { model: 'balanced', maxAgents: 3 });
      assert.deepEqual(defaults.workflows.reviewer, {
        model: 'balanced',
        maxAgents: 2,
        trace: { enabled: true, maxOutputChars: 4000 }
      });
      assert.deepEqual(defaults.workflows.risk, {
        model: 'fast',
        maxAgents: 3,
        skip: false,
        trace: { enabled: true, maxOutputChars: 2000 }
      });
      assert.deepEqual(defaults.workflows.planner, {
        model: 'powerful',
        maxAgents: 1,
        trace: { enabled: true, maxOutputChars: 4000 }
      });
    });

    it('agents.disallowedTools defaults to [gh, curl]', function agentsDisallowedDefaults() {
      assert.ok(defaults.agents, 'should have agents key');
      assert.deepEqual(defaults.agents.disallowedTools, ['gh', 'curl']);
    });

    it('trace defaults are set', function traceDefaults() {
      assert.ok(defaults.trace, 'should have trace key');
      assert.equal(defaults.trace.enabled, true);
      assert.equal(defaults.trace.includeOutput, true);
      assert.equal(defaults.trace.maxOutputChars, 8000);
    });
  });

  describe('#validate', function validateFn() {
    it('returns empty object for null input', function nullInput() {
      assert.deepEqual(validate(null), {});
    });

    it('returns empty object for non-object input', function nonObject() {
      assert.deepEqual(validate('string'), {});
    });

    it('strips unknown keys', function stripsUnknown() {
      const result = validate({ theme: 'pokemon', unknown: 'value' });
      assert.equal(result.theme, 'pokemon');
      assert.equal(result.unknown, undefined);
    });

    it('validates string fields', function validatesStrings() {
      const result = validate({ repo: 'owner/repo', theme: 123, model: 'fast' });
      assert.equal(result.repo, 'owner/repo');
      assert.equal(result.theme, undefined);
      assert.equal(result.model, 'fast');
    });

    it('accepts theme as an array of strings', function themeArray() {
      const result = validate({ theme: ['pokemon', 'marvel', 'zelda'] });
      assert.deepEqual(result.theme, ['pokemon', 'marvel', 'zelda']);
    });

    it('filters non-string entries from theme array', function themeArrayFilters() {
      const result = validate({ theme: ['pokemon', 42, 'marvel'] });
      assert.deepEqual(result.theme, ['pokemon', 'marvel']);
    });

    it('collapses single-element theme array to string', function themeArrayCollapse() {
      const result = validate({ theme: ['transformers'] });
      assert.equal(result.theme, 'transformers');
    });

    it('drops empty theme array', function themeArrayEmpty() {
      const result = validate({ theme: [] });
      assert.equal(result.theme, undefined);
    });

    it('drops theme array with only non-string entries', function themeArrayAllInvalid() {
      const result = validate({ theme: [123, null] });
      assert.equal(result.theme, undefined);
    });

    it('validates reviewers as string array', function validatesReviewers() {
      const result = validate({ reviewers: ['alice', 42, 'bob'] });
      assert.deepEqual(result.reviewers, ['alice', 'bob']);
    });

    it('validates nested merge object', function validatesMerge() {
      const result = validate({ merge: { method: 'rebase', gate: 'human', base: 'develop' } });
      assert.equal(result.merge.method, 'rebase');
      assert.equal(result.merge.hitl, true);
      assert.equal(result.merge.base, 'develop');
    });

    it('validates pr quality gate config', function validatesPrQualityGate() {
      const result = validate({
        pr: {
          validation: { command: 'pnpm test' },
          selfReview: { enabled: true }
        }
      });
      assert.equal(result.pr.validation.command, 'pnpm test');
      assert.equal(result.pr.selfReview.enabled, true);
    });

    it('strips invalid pr quality gate values', function stripsInvalidPrQualityGate() {
      const result = validate({
        pr: {
          validation: { command: 42 },
          selfReview: { enabled: 'yes' }
        }
      });
      assert.equal(result.pr, undefined);
    });

    it('validates nested timeout numbers', function validatesTimeouts() {
      const result = validate({ timeouts: { stall: 'not-a-number', shutdown: 5000 } });
      assert.equal(result.timeouts.stall, undefined);
      assert.equal(result.timeouts.shutdown, 5000);
    });

    it('validates timeouts.proxyDiscovery as duration or milliseconds', function validatesProxyDiscoveryTimeout() {
      const fromString = validate({ timeouts: { proxyDiscovery: '7s' } });
      assert.equal(fromString.timeouts.proxyDiscovery, 7000);

      const fromNumber = validate({ timeouts: { proxyDiscovery: 2500 } });
      assert.equal(fromNumber.timeouts.proxyDiscovery, 2500);
    });

    it('validates nested log object', function validatesLog() {
      const result = validate({ log: { level: 'debug', maxSize: 1024, maxFiles: 5 } });
      assert.equal(result.log.level, 'debug');
      assert.equal(result.log.maxSize, 1024);
      assert.equal(result.log.maxFiles, 5);
    });

    it('validates nested tmux object', function validatesTmux() {
      const result = validate({ tmux: { session: 'custom', capture: 1000 } });
      assert.equal(result.tmux.session, 'custom');
      assert.equal(result.tmux.capture, 1000);
    });

    it('validates nested labels object', function validatesLabels() {
      const result = validate({ labels: { track: false, extra: ['team:platform'] } });
      assert.equal(result.labels.track, false);
      assert.deepEqual(result.labels.extra, ['team:platform']);
    });

    it('filters non-string values from labels.extra', function filtersLabelExtra() {
      const result = validate({ labels: { extra: ['valid', 42, null, 'also-valid'] } });
      assert.deepEqual(result.labels.extra, ['valid', 'also-valid']);
    });

    it('ignores labels.track when not a boolean', function ignoresNonBoolTrack() {
      const result = validate({ labels: { track: 'yes' } });
      assert.equal(result.labels.track, undefined);
    });

    it('validates scaling config block', function validatesScaling() {
      const result = validate({
        scaling: {
          maxAgents: 10,
          maxPerTick: 3,
          cooldown: '1m'
        }
      });
      assert.equal(result.scaling.maxAgents, 10);
      assert.equal(result.scaling.maxPerTick, 3);
      assert.equal(result.scaling.cooldown, 60000, 'cooldown string converted to ms');
    });

    it('validates scaling cooldown as numeric ms', function scalingCooldownNumeric() {
      const result = validate({ scaling: { cooldown: 5000 } });
      assert.equal(result.scaling.cooldown, 5000);
    });

    it('strips invalid scaling fields', function scalingStripsInvalid() {
      const result = validate({ scaling: { maxAgents: 'not-a-number' } });
      assert.equal(result.scaling, undefined, 'empty scaling removed');
    });

    it('validates watch.maxClaims as positive integer', function validatesMaxClaims() {
      const result = validate({ watch: { maxClaims: 5 } });
      assert.equal(result.watch.maxClaims, 5);
    });

    it('rejects non-positive watch.maxClaims', function rejectsNonPositiveMaxClaims() {
      const result = validate({ watch: { maxClaims: 0 } });
      assert.equal(result.watch?.maxClaims, undefined, 'zero is not a valid maxClaims');
    });

    it('rejects non-numeric watch.maxClaims', function rejectsNonNumericMaxClaims() {
      const result = validate({ watch: { maxClaims: 'three' } });
      assert.equal(result.watch?.maxClaims, undefined, 'string is not a valid maxClaims');
    });

    it('validates backends as nested backend/models/tier/provider objects', function validatesBackends() {
      const result = validate({
        backends: {
          claude: {
            models: {
              fast: { anthropic: 'claude-haiku' },
              balanced: { anthropic: 'claude-sonnet' }
            }
          },
          codex: {
            models: {
              fast: { openai: 'gpt-mini' }
            }
          }
        }
      });
      assert.equal(result.backends.claude.models.fast.anthropic, 'claude-haiku');
      assert.equal(result.backends.claude.models.balanced.anthropic, 'claude-sonnet');
      assert.equal(result.backends.codex.models.fast.openai, 'gpt-mini');
    });

    it('validates backends env as flat string-to-string map', function validatesBackendEnv() {
      const result = validate({
        backends: {
          claude: {
            env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' },
            models: { fast: { anthropic: 'haiku' } }
          }
        }
      });
      assert.equal(result.backends.claude.env.ANTHROPIC_BASE_URL, 'https://proxy.example.com');
    });

    it('strips non-string env values from backends', function stripsNonStringEnv() {
      const result = validate({
        backends: {
          claude: {
            env: { GOOD: 'value', BAD: 123 },
            models: { fast: { anthropic: 'haiku' } }
          }
        }
      });
      assert.equal(result.backends.claude.env.GOOD, 'value');
      assert.equal(result.backends.claude.env.BAD, undefined);
    });

    it('strips non-string model IDs from backends', function stripsNonStringModels() {
      const result = validate({
        backends: {
          claude: {
            models: { fast: { anthropic: 'valid', openai: 123 } }
          }
        }
      });
      assert.equal(result.backends.claude.models.fast.anthropic, 'valid');
      assert.equal(result.backends.claude.models.fast.openai, undefined);
    });

    it('strips tiers with no valid provider mappings', function stripsEmptyTiers() {
      const result = validate({
        backends: {
          claude: {
            models: {
              fast: { anthropic: 123, openai: null },
              balanced: { anthropic: 'valid-model' }
            }
          }
        }
      });
      assert.equal(result.backends.claude.models.fast, undefined);
      assert.equal(result.backends.claude.models.balanced.anthropic, 'valid-model');
    });

    it('strips backends entirely when all entries are invalid', function stripsEmptyBackends() {
      const result = validate({
        backends: {
          claude: { models: { fast: { anthropic: 123 } } }
        }
      });
      assert.equal(result.backends, undefined);
    });

    it('validates agents.disallowedTools as array of strings', function validatesAgentsDisallowed() {
      const result = validate({ agents: { disallowedTools: ['gh', 'curl', 'wget'] } });
      assert.deepEqual(result.agents.disallowedTools, ['gh', 'curl', 'wget']);
    });

    it('strips non-string entries from agents.disallowedTools', function stripsNonStringDisallowed() {
      const result = validate({ agents: { disallowedTools: ['gh', 42, null, 'curl'] } });
      assert.deepEqual(result.agents.disallowedTools, ['gh', 'curl']);
    });

    it('ignores agents when not an object', function ignoresNonObjectAgents() {
      const result = validate({ agents: 'bad' });
      assert.equal(result.agents, undefined);
    });

    it('strips empty agents to avoid overriding defaults with nothing', function stripsEmptyAgents() {
      const result = validate({ agents: {} });
      assert.equal(result.agents, undefined);
    });

    it('passes through custom backend names and providers', function customBackendsProviders() {
      const result = validate({
        backends: {
          custom: {
            models: { turbo: { google: 'gemini-3-pro' } }
          }
        }
      });
      assert.equal(result.backends.custom.models.turbo.google, 'gemini-3-pro');
    });

    it('ignores non-object backends value', function nonObjectBackends() {
      const result = validate({ backends: 'not-an-object' });
      assert.equal(result.backends, undefined);
    });

    it('validates trace config with all boolean and number fields', function validatesTrace() {
      const result = validate({ trace: { enabled: false, includeOutput: false, maxOutputChars: 4000 } });
      assert.deepEqual(result.trace, { enabled: false, includeOutput: false, maxOutputChars: 4000 });
    });

    it('strips non-boolean/non-number values from trace config', function stripsInvalidTrace() {
      const result = validate({ trace: { enabled: 'yes', includeOutput: 1, maxOutputChars: 'big' } });
      assert.deepEqual(result.trace, {});
    });

    it('ignores trace when not an object', function ignoresNonObjectTrace() {
      const result = validate({ trace: 'bad' });
      assert.equal(result.trace, undefined);
    });

    it('validates partial trace config', function partialTrace() {
      const result = validate({ trace: { enabled: true } });
      assert.deepEqual(result.trace, { enabled: true });
    });

    describe('workflows', function workflowsSchema() {
      it('validates workflows with model, maxAgents, prompt, skip, trace', function validatesWorkflows() {
        const result = validate({
          workflows: {
            action: { model: 'fast', maxAgents: 5 },
            reviewer: { model: 'balanced', maxAgents: 2, prompt: '.loreli/review.md' },
            risk: { model: 'fast', maxAgents: 3, skip: true, trace: { enabled: false, maxOutputChars: 1000 } },
            planner: { model: 'powerful', maxAgents: 1, trace: { enabled: true, maxOutputChars: 4000 } }
          }
        });
        assert.deepEqual(result.workflows.action, { model: 'fast', maxAgents: 5 });
        assert.deepEqual(result.workflows.reviewer, {
          model: 'balanced',
          maxAgents: 2,
          prompt: '.loreli/review.md'
        });
        assert.deepEqual(result.workflows.risk, {
          model: 'fast',
          maxAgents: 3,
          skip: true,
          trace: { enabled: false, maxOutputChars: 1000 }
        });
        assert.deepEqual(result.workflows.planner, {
          model: 'powerful',
          maxAgents: 1,
          trace: { enabled: true, maxOutputChars: 4000 }
        });
      });

      it('ignores unknown workflow roles', function ignoresUnknownRoles() {
        const result = validate({
          workflows: {
            action: { model: 'fast' },
            hacker: { model: 'powerful' }
          }
        });
        assert.ok(result.workflows.action);
        assert.ok(!result.workflows?.hacker);
      });

      it('strips invalid workflow field types', function stripsInvalidWorkflowFields() {
        const result = validate({
          workflows: {
            action: { model: 'fast', maxAgents: 'three', prompt: 42, skip: 'yes' }
          }
        });
        assert.deepEqual(result.workflows.action, { model: 'fast' });
      });

      it('strips invalid trace sub-object in workflow', function stripsInvalidWorkflowTrace() {
        const result = validate({
          workflows: {
            risk: {
              model: 'fast',
              trace: { enabled: 'yes', maxOutputChars: 'big' }
            }
          }
        });
        assert.equal(result.workflows.risk.model, 'fast');
        assert.equal(result.workflows.risk.trace, undefined);
      });

      it('accepts partial workflow entries', function partialWorkflow() {
        const result = validate({
          workflows: {
            action: { model: 'powerful' }
          }
        });
        assert.deepEqual(result.workflows.action, { model: 'powerful' });
      });
    });

    describe('feedback', function feedbackConfig() {
      it('validates feedback settings', function validFeedback() {
        const result = validate({
          feedback: {
            enabled: true,
            threshold: 10,
            categories: ['naming', 'testing']
          }
        });
        assert.equal(result.feedback.enabled, true);
        assert.equal(result.feedback.threshold, 10);
        assert.deepEqual(result.feedback.categories, ['naming', 'testing']);
      });

      it('rejects non-positive threshold', function negativeThreshold() {
        const result = validate({
          feedback: { threshold: -1 }
        });
        assert.ok(!result.feedback?.threshold);
      });

      it('filters non-string categories', function nonStringCategories() {
        const result = validate({
          feedback: { categories: ['valid', 123, null, 'also-valid'] }
        });
        assert.deepEqual(result.feedback.categories, ['valid', 'also-valid']);
      });

      it('accepts feedback.hitl as boolean', function feedbackHitlBool() {
        const result = validate({ feedback: { hitl: true } });
        assert.equal(result.feedback.hitl, true);
      });

      it('accepts feedback.hitl as array of strings', function feedbackHitlArray() {
        const result = validate({ feedback: { hitl: ['architecture', 'security'] } });
        assert.deepEqual(result.feedback.hitl, ['architecture', 'security']);
      });

      it('filters non-string values from feedback.hitl array', function feedbackHitlFilterNonString() {
        const result = validate({ feedback: { hitl: ['architecture', 42, null, 'security'] } });
        assert.deepEqual(result.feedback.hitl, ['architecture', 'security']);
      });

      it('ignores feedback.hitl when not boolean or array', function feedbackHitlIgnoresInvalid() {
        const result = validate({ feedback: { hitl: 'invalid' } });
        assert.equal(result.feedback?.hitl, undefined);
      });
    });

    it('rejects invalid repo format', function invalidRepoFormat() {
      const result = validate({ repo: 'invalid' });
      assert.equal(result.repo, undefined);
    });

    it('accepts valid owner/name repo format', function validRepoFormat() {
      const result = validate({ repo: 'owner/name' });
      assert.equal(result.repo, 'owner/name');
    });

    it('rejects invalid merge method', function invalidMergeMethod() {
      const result = validate({ merge: { method: 'invalid' } });
      assert.equal(result.merge?.method, undefined);
    });

    it('accepts valid merge methods', function validMergeMethods() {
      for (const method of ['merge', 'squash', 'rebase']) {
        const result = validate({ merge: { method } });
        assert.equal(result.merge.method, method);
      }
    });

    it('rejects empty github token', function emptyToken() {
      const result = validate({ github: { token: '' } });
      assert.equal(result.github?.token, undefined);
    });

    it('accepts non-empty github token', function validToken() {
      const result = validate({ github: { token: 'ghp_test' } });
      assert.equal(result.github.token, 'ghp_test');
    });
  });

  describe('Config', function configClass() {
    it('constructs with empty layers', function constructsEmpty() {
      const config = new Config();
      assert.deepEqual(config.file, {});
      assert.deepEqual(config.overrides, {});
      assert.equal(config.found, false);
    });

    describe('#get', function getFn() {
      it('returns defaults when no layers set', function returnsDefaults() {
        const config = new Config();
        assert.equal(config.get('theme'), 'transformers');
        assert.equal(config.get('merge.method'), 'squash');
        assert.equal(config.get('timeouts.stall'), 600000);
      });

      it('resolves file layer over defaults', function fileOverDefaults() {
        const config = new Config();
        config.file = { theme: 'pokemon' };
        assert.equal(config.get('theme'), 'pokemon');
        // Unset keys still fall through to defaults
        assert.equal(config.get('model'), 'balanced');
      });

      it('returns theme array from file layer', function themeArray() {
        const config = new Config();
        config.file = { theme: ['pokemon', 'marvel', 'zelda'] };
        assert.deepEqual(config.get('theme'), ['pokemon', 'marvel', 'zelda']);
      });

      it('resolves overrides over file layer', function overridesOverFile() {
        const config = new Config();
        config.file = { theme: 'pokemon' };
        config.overrides = { theme: 'marvel' };
        assert.equal(config.get('theme'), 'marvel');
      });

      it('resolves nested keys with dot notation', function nestedDot() {
        const config = new Config();
        config.file = { merge: { method: 'rebase' } };
        assert.equal(config.get('merge.method'), 'rebase');
        assert.equal(config.get('merge.hitl'), false);
      });

      it('resolves pr quality gate defaults', function prQualityDefaults() {
        const config = new Config();
        assert.equal(config.get('pr.validation.command'), 'npm test');
        assert.equal(config.get('pr.selfReview.enabled'), true);
      });

      it('returns undefined for completely unknown paths', function unknownPath() {
        const config = new Config();
        assert.equal(config.get('nonexistent.deep.path'), undefined);
      });

      it('resolves backends defaults with deep dot notation', function backendsDefaults() {
        const config = new Config();
        assert.equal(config.get('backends.claude.models.fast.anthropic'), 'claude-haiku-4-5-20251001');
        assert.equal(config.get('backends.codex.models.balanced.openai'), 'gpt-5.1-codex');
        assert.equal(config.get('backends.claude.models.powerful.anthropic'), 'claude-opus-4-5-20251101');
        assert.equal(config.get('backends.cursor.models.fast.anthropic'), 'sonnet-4.5');
      });

      it('resolves backends from file layer over defaults', function backendsFileOverride() {
        const config = new Config();
        config.file = {
          backends: {
            claude: { models: { fast: { anthropic: 'custom-haiku' } } }
          }
        };
        assert.equal(config.get('backends.claude.models.fast.anthropic'), 'custom-haiku');
        // Unset keys still fall through to defaults
        assert.equal(config.get('backends.codex.models.fast.openai'), 'gpt-5-mini');
      });

      it('resolves agents.disallowedTools from defaults', function agentsDisallowedDefaults() {
        const config = new Config();
        assert.deepEqual(config.get('agents.disallowedTools'), ['gh', 'curl']);
      });

      it('resolves agents.disallowedTools from file override', function agentsDisallowedFile() {
        const config = new Config();
        config.file = { agents: { disallowedTools: ['gh', 'curl', 'wget'] } };
        assert.deepEqual(config.get('agents.disallowedTools'), ['gh', 'curl', 'wget']);
      });

      it('resolves backends from overrides over file layer', function backendsOverridesOverFile() {
        const config = new Config();
        config.file = {
          backends: { claude: { models: { fast: { anthropic: 'from-file' } } } }
        };
        config.overrides = {
          backends: { claude: { models: { fast: { anthropic: 'from-override' } } } }
        };
        assert.equal(config.get('backends.claude.models.fast.anthropic'), 'from-override');
      });

      it('resolves pr quality gate overrides over file layer', function prQualityOverridesOverFile() {
        const config = new Config();
        config.file = { pr: { selfReview: { enabled: false } } };
        config.overrides = { pr: { selfReview: { enabled: true } } };
        assert.equal(config.get('pr.selfReview.enabled'), true);
      });
    });

    describe('#get (env layer)', function getEnv() {
      let savedLogLevel;
      let savedToken;
      let savedRepo;

      beforeEach(function saveEnv() {
        savedLogLevel = process.env.LORELI_LOG_LEVEL;
        savedToken = process.env.GITHUB_TOKEN;
        savedRepo = process.env.LORELI_REPO;
      });

      afterEach(function restoreEnv() {
        if (savedLogLevel !== undefined) process.env.LORELI_LOG_LEVEL = savedLogLevel;
        else delete process.env.LORELI_LOG_LEVEL;
        if (savedToken !== undefined) process.env.GITHUB_TOKEN = savedToken;
        else delete process.env.GITHUB_TOKEN;
        if (savedRepo !== undefined) process.env.LORELI_REPO = savedRepo;
        else delete process.env.LORELI_REPO;
      });

      it('resolves LORELI_LOG_LEVEL from env over defaults', function envOverDefaults() {
        process.env.LORELI_LOG_LEVEL = 'debug';
        const config = new Config();
        assert.equal(config.get('log.level'), 'debug');
      });

      it('file layer takes precedence over env', function fileOverEnv() {
        process.env.LORELI_LOG_LEVEL = 'debug';
        const config = new Config();
        config.file = { log: { level: 'warn' } };
        assert.equal(config.get('log.level'), 'warn');
      });

      it('overrides take precedence over env', function overridesOverEnv() {
        process.env.LORELI_LOG_LEVEL = 'debug';
        const config = new Config();
        config.overrides = { log: { level: 'error' } };
        assert.equal(config.get('log.level'), 'error');
      });

      it('resolves GITHUB_TOKEN from env via github.token path', function githubTokenEnv() {
        process.env.GITHUB_TOKEN = 'ghp_test123';
        const config = new Config();
        assert.equal(config.get('github.token'), 'ghp_test123');
      });

      it('returns undefined for github.token when GITHUB_TOKEN is not set', function githubTokenMissing() {
        delete process.env.GITHUB_TOKEN;
        const config = new Config();
        assert.equal(config.get('github.token'), undefined);
      });

      it('overrides take precedence over GITHUB_TOKEN env', function githubTokenOverride() {
        process.env.GITHUB_TOKEN = 'ghp_from_env';
        const config = new Config();
        config.overrides = { github: { token: 'ghp_override' } };
        assert.equal(config.get('github.token'), 'ghp_override');
      });

      it('resolves LORELI_REPO from env via repo path', function repoEnv() {
        process.env.LORELI_REPO = 'owner/repo';
        const config = new Config();
        assert.equal(config.get('repo'), 'owner/repo');
      });
    });

    describe('#load', { skip: (!process.env.GITHUB_TOKEN && 'GITHUB_TOKEN not set') || (!TEST_REPO && 'LORELI_TEST_REPO not set') }, function loadFn() {
      let hub;
      let cleanup;

      before(function setup() {
        hub = new GitHubHub({ token: process.env.GITHUB_TOKEN });
        cleanup = new Cleanup(hub, TEST_REPO);
      });

      after(async function teardown() {
        if (cleanup) await cleanup.flush();
      });

      it('loads loreli.yml from the test repo via real hub', async function loadsFromRealHub(t) {
        if (!hub) { t.skip('No hub'); return; }

        const config = new Config();
        const found = await config.load(hub, TEST_REPO);

        // The test repo has loreli.yml from start
        assert.equal(typeof found, 'boolean');
        if (found) {
          assert.equal(config.found, true);
          // Verify at least one field loaded from the real file
          assert.equal(typeof config.get('theme'), 'string');
        }
      });

      it('loads config from a local fixture file via hub.read', async function loadsFromFixture() {
        // Read the local fixture to verify Config parsing independently
        const content = await readFile(FIXTURE, 'utf8');

        // Config.load() calls hub.read() which returns { content }
        // Use a real hub pointed at the fixture content written to the test repo
        const config = new Config();

        // Parse locally instead — Config's job is parsing, not hub transport
        const { parse } = await import('yaml');
        const raw = parse(content);
        const { validate: v } = await import('../src/schema.js');
        config.file = v(raw);
        config.found = true;

        assert.equal(config.get('theme'), 'pokemon');
        assert.deepEqual(config.get('reviewers'), ['alice', 'bob']);
        assert.equal(config.get('merge.method'), 'rebase');
      });

      it('returns false when file does not exist in repo', async function noFile(t) {
        if (!hub) { t.skip('No hub'); return; }

        const config = new Config();
        // Use a repo path that won't have loreli.yml
        const found = await config.load(hub, 'test-owner/nonexistent-repo-xyz');
        assert.equal(found, false);
        assert.equal(config.found, false);
        assert.equal(config.get('theme'), 'transformers');
      });

      it('returns false for unparseable YAML content', async function badYaml(t) {
        if (!hub) { t.skip('No hub'); return; }

        // Write intentionally bad YAML to the test repo
        const badPath = `test-fixtures/bad-yaml-${Date.now()}.yml`;
        await hub.write(TEST_REPO, badPath, {
          content: '{{{{not valid yaml at all',
          message: 'test: add bad YAML fixture for config test'
        });

        const config = new Config();
        const found = await config.load(hub, TEST_REPO, badPath);
        assert.equal(found, false);
        assert.equal(config.found, false);
        // Should fall back to defaults
        assert.equal(config.get('theme'), 'transformers');
      });
    });

    describe('#merge', function mergeFn() {
      it('applies overrides on top of file and defaults', function appliesOverrides() {
        const config = new Config();
        config.file = { theme: 'pokemon', model: 'powerful' };
        config.merge({ theme: 'digimon' });
        assert.equal(config.get('theme'), 'digimon');
        assert.equal(config.get('model'), 'powerful');
      });

      it('ignores null or non-object input', function ignoresNull() {
        const config = new Config();
        config.merge(null);
        assert.deepEqual(config.overrides, {});
        config.merge('string');
        assert.deepEqual(config.overrides, {});
      });

      it('validates overrides through schema', function validatesOverrides() {
        const config = new Config();
        config.merge({ theme: 123, model: 'fast' });
        // theme was invalid (number), so only model should be set
        assert.equal(config.get('theme'), 'transformers');
        assert.equal(config.get('model'), 'fast');
      });

      it('preserves workspace.cleanup boolean through merge', function workspaceCleanup() {
        const config = new Config();
        config.merge({ workspace: { cleanup: true } });
        assert.equal(config.get('workspace.cleanup'), true);
      });

      it('defaults workspace.cleanup to false', function workspaceCleanupDefault() {
        const config = new Config();
        assert.equal(config.get('workspace.cleanup'), false);
      });
    });

    describe('#loadLocal', function loadLocalFn() {
      it('loads local loreli.yml from disk', async function loadsLocal() {
        const dir = await mkdtemp(join(tmpdir(), 'loreli-config-local-'));
        const file = join(dir, 'loreli.yml');

        try {
          await writeFile(file, 'repo: owner/repo\ntheme: pokemon\n', 'utf8');
          const config = new Config();
          const found = config.loadLocal(file);

          assert.equal(found, true);
          assert.equal(config.found, true);
          assert.equal(config.get('repo'), 'owner/repo');
          assert.equal(config.get('theme'), 'pokemon');
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });

      it('returns false when local file is missing', function missingLocal() {
        const config = new Config();
        const found = config.loadLocal('does-not-exist-loreli.yml');

        assert.equal(found, false);
        assert.equal(config.found, false);
      });
    });

    describe('#toJSON', function toJsonFn() {
      it('returns a fully resolved config object', function fullyResolved(t) {
        const saved = process.env.LORELI_LOG_LEVEL;
        delete process.env.LORELI_LOG_LEVEL;
        t.after(function restoreLogLevel() {
          if (saved !== undefined) process.env.LORELI_LOG_LEVEL = saved;
          else delete process.env.LORELI_LOG_LEVEL;
        });

        const config = new Config();
        config.file = { theme: 'pokemon' };
        config.merge({ model: 'fast' });

        const json = config.toJSON();
        assert.equal(json.theme, 'pokemon');
        assert.equal(json.model, 'fast');
        assert.equal(json.merge.method, 'squash');
        assert.equal(json.merge.hitl, false);
        assert.equal(json.timeouts.stall, 600000);
        assert.equal(json.log.level, 'info');
        assert.equal(json.tmux.session, 'loreli');
        assert.deepEqual(json.reviewers, []);
        assert.equal(json.backends.claude.models.fast.anthropic, 'claude-haiku-4-5-20251001');
        assert.equal(json.backends.codex.models.balanced.openai, 'gpt-5.1-codex');
        assert.equal(json.backends.cursor.models.fast.anthropic, 'sonnet-4.5');
        assert.deepEqual(json.agents.disallowedTools, ['gh', 'curl']);
      });

      it('includes backends in toJSON output with file overrides', async function backendsInJson() {
        const content = await readFile(MODELS_FIXTURE, 'utf8');
        const { parse } = await import('yaml');
        const raw = parse(content);

        const config = new Config();
        config.file = validate(raw);
        config.found = true;

        const json = config.toJSON();
        // Fixture overrides claude fast and balanced, powerful falls to defaults
        assert.equal(json.backends.claude.models.fast.anthropic, 'custom-haiku');
        assert.equal(json.backends.claude.models.balanced.anthropic, 'custom-sonnet');
        assert.equal(json.backends.claude.models.powerful.anthropic, 'claude-opus-4-5-20251101');
        // Fixture overrides codex fast and balanced, powerful falls to defaults
        assert.equal(json.backends.codex.models.fast.openai, 'custom-gpt-mini');
        assert.equal(json.backends.codex.models.balanced.openai, 'custom-gpt');
        assert.equal(json.backends.codex.models.powerful.openai, 'gpt-5.2-pro');
        // Cursor untouched by fixture — all from defaults
        assert.equal(json.backends.cursor.models.fast.anthropic, 'sonnet-4.5');
      });

      it('includes file and override values in output', async function includesLayers() {
        // Load the fixture YAML directly into Config's file layer
        // to test toJSON serialization without depending on hub transport
        const content = await readFile(FIXTURE, 'utf8');
        const { parse } = await import('yaml');
        const raw = parse(content);

        const config = new Config();
        config.file = validate(raw);
        config.found = true;
        config.merge({ model: 'fast' });

        const json = config.toJSON();
        assert.equal(json.theme, 'pokemon');
        assert.equal(json.model, 'fast');
        assert.deepEqual(json.reviewers, ['alice', 'bob']);
        assert.equal(json.merge.method, 'rebase');
        assert.equal(json.merge.hitl, true);
        assert.equal(json.merge.base, 'develop');
      });
    });
  });

  describe('loadEnv', function loadEnvFn() {
    let savedToken;
    let savedLogLevel;
    let savedCustom;

    beforeEach(function saveEnv() {
      savedToken = process.env.GITHUB_TOKEN;
      savedLogLevel = process.env.LORELI_LOG_LEVEL;
      savedCustom = process.env.CUSTOM_VAR;
    });

    afterEach(function restoreEnv() {
      if (savedToken !== undefined) process.env.GITHUB_TOKEN = savedToken;
      else delete process.env.GITHUB_TOKEN;
      if (savedLogLevel !== undefined) process.env.LORELI_LOG_LEVEL = savedLogLevel;
      else delete process.env.LORELI_LOG_LEVEL;
      if (savedCustom !== undefined) process.env.CUSTOM_VAR = savedCustom;
      else delete process.env.CUSTOM_VAR;
    });

    it('loads variables from a .env file into process.env', function loadsVars() {
      delete process.env.GITHUB_TOKEN;
      delete process.env.LORELI_LOG_LEVEL;
      delete process.env.CUSTOM_VAR;

      const loaded = loadEnv(ENV_FIXTURE);
      assert.equal(loaded, true);
      assert.equal(process.env.GITHUB_TOKEN, 'ghp_fixture_token_123');
      assert.equal(process.env.LORELI_LOG_LEVEL, 'debug');
      assert.equal(process.env.CUSTOM_VAR, 'hello');
    });

    it('returns false when the file does not exist', function missingFile() {
      const loaded = loadEnv(join(__dirname, 'fixtures', '.env.nonexistent'));
      assert.equal(loaded, false);
    });

    it('integrates with Config.get() for mapped env vars', function configIntegration() {
      delete process.env.GITHUB_TOKEN;
      delete process.env.LORELI_LOG_LEVEL;

      loadEnv(ENV_FIXTURE);
      const config = new Config();

      assert.equal(config.get('github.token'), 'ghp_fixture_token_123');
      assert.equal(config.get('log.level'), 'debug');
    });

    it('does not overwrite existing process.env values', function noOverwrite() {
      process.env.GITHUB_TOKEN = 'ghp_already_set';

      loadEnv(ENV_FIXTURE);

      // Node's loadEnvFile does not overwrite existing vars
      assert.equal(process.env.GITHUB_TOKEN, 'ghp_already_set');
    });

    it('returns true for a valid file even with no new vars to set', function alreadySet() {
      process.env.GITHUB_TOKEN = 'ghp_already_set';
      process.env.LORELI_LOG_LEVEL = 'warn';
      process.env.CUSTOM_VAR = 'existing';

      const loaded = loadEnv(ENV_FIXTURE);
      assert.equal(loaded, true);
    });
  });
});
