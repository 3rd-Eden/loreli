import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config } from '../../../config/src/index.js';
import { hub as createHub, definitions } from '../../../hub/src/index.js';
import { logger, bind } from '../../../log/src/index.js';

const log = logger('bootstrap');

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCAFFOLDING = join(__dirname, '..', '..', 'scaffolding');

/**
 * Manifest of required files that bootstrap discovers and repairs.
 *
 * Single-file entries have a `source` string pointing to a scaffolding file.
 * Directory entries have a `sourceDir` string pointing to a scaffolding
 * directory whose contents are each scaffolded as individual files.
 *
 * @type {Array<{key: string, target: string, source?: string, sourceDir?: string}>}
 */
const REQUIRED = [
  { key: 'pr', target: '.github/pull_request_template.md', source: 'pull-request.md' },
  { key: 'issue', target: '.github/ISSUE_TEMPLATE', sourceDir: 'ISSUE_TEMPLATE' },
  { key: 'config', target: 'loreli.yml', source: 'loreli.yml' }
];

export default {
  bootstrap: {
    title: 'Bootstrap',
    description: 'Initialize orchestration for a target GitHub repository. Validates access, discovers or scaffolds templates and loreli.yml, loads config, and reports the detected environment. Safe to re-run — only creates files that are absent.',
    schema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repository in "owner/name" format.' },
        theme: { type: 'string', description: 'Agent theme: transformers, pokemon, marvel, or digimon.' },
        reviewers: {
          type: 'array', items: { type: 'string' },
          description: 'GitHub usernames for human merge gate. Empty = auto-merge.'
        }
      },
      required: ['repo']
    },
    /**
     * @param {object} args - Tool arguments.
     * @param {object} ctx - Execution context (hub, registry, storage, etc.).
     * @returns {Promise<object>} Bootstrap result with environment info and templates.
     */
    async exec(args, ctx) {
      const { repo } = args;
      log.info(`bootstrapping: ${repo}`);

      // 0. Create hub if not yet attached (token comes from env or config)
      if (!ctx.hub) {
        ctx.hub = createHub({ config: ctx.config });
      }

      // 1. Discover environment
      const backendRegistry = ctx.backendRegistry;
      await backendRegistry.discover();
      const backends = backendRegistry.available();
      const providers = backendRegistry.providers();

      // Determine review strategy
      let strategy = 'error';
      if (providers.length >= 2) strategy = 'yin-yang';
      else if (providers.length === 1) strategy = 'fresh-instance';
      else if (ctx.samplingAvailable) strategy = 'mcp-sampling';

      log.info(`backends: ${backends.map(function name(b) { return b.name; }).join(', ') || 'none'}, strategy: ${strategy}`);

      // 2. Discover existing files
      const templates = await ctx.hub.discover(repo);

      // 3. Scaffold any missing required files
      const scaffolded = [];
      const toScaffold = [];

      for (const entry of REQUIRED) {
        if (!templates[entry.key]) {
          if (entry.sourceDir) {
            // Directory-based template: read all files in the source directory
            const dir = join(SCAFFOLDING, entry.sourceDir);
            const files = await readdir(dir);
            for (const file of files) {
              const content = await readFile(join(dir, file), 'utf8');
              toScaffold.push({ path: `${entry.target}/${file}`, content });
            }
          } else {
            const content = await readFile(join(SCAFFOLDING, entry.source), 'utf8');
            toScaffold.push({ path: entry.target, content });
          }
          scaffolded.push(entry.target);
        }
      }

      if (toScaffold.length) {
        log.info(`scaffolding ${toScaffold.length} files: ${scaffolded.join(', ')}`);
        await ctx.hub.scaffold(repo, toScaffold);
      }

      // 4. Load config from loreli.yml (guaranteed to exist after scaffolding)
      const config = new Config();
      await config.load(ctx.hub, repo);

      // 5. Merge bootstrap param overrides
      const overrides = {};
      if (args.theme) overrides.theme = args.theme;
      if (args.reviewers) overrides.reviewers = args.reviewers;
      config.merge(overrides);

      const theme = config.get('theme');

      // 6. Ensure agent labels exist in the repo
      let ensuredLabels = [];
      if (config.get('labels.track') !== false) {
        const labelNames = ['loreli', 'role:planner', 'role:action', 'role:reviewer'];
        for (const backend of backends) {
          if (backend.provider && backend.provider !== 'unknown') {
            labelNames.push(`provider:${backend.provider}`);
          }
        }
        // Include user-configured extra labels
        const extra = config.get('labels.extra') ?? [];
        for (const name of extra) labelNames.push(name);

        const unique = [...new Set(labelNames)];
        ensuredLabels = await ctx.hub.ensure(repo, definitions(unique));
      }

      // 7. Initialize session storage
      const sessionId = `${repo.replace('/', '-')}-${Date.now()}`;
      await ctx.storage.init(sessionId, config.toJSON());

      // 8. Bind the logging subsystem to this session and config
      bind({ session: sessionId, config });
      log.info(`session initialized: ${sessionId}`);

      // Wire rate limit warnings to the logger
      if (ctx.hub.onRateLimitWarning !== undefined || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ctx.hub), 'onRateLimitWarning')) {
        ctx.hub.onRateLimitWarning = function warnRateLimit(info) {
          log.warn(`rate limit low: ${info.remaining}/${info.limit} (${Math.round(info.ratio * 100)}%), resets ${info.reset}`);
        };
      }

      // Attach config and repo to context for downstream tools
      ctx.config = config;
      ctx.repo = repo;
      ctx.sessionId = sessionId;

      // Wire the orchestrator with the now-available hub and config
      if (ctx.orchestrator) {
        ctx.orchestrator.hub = ctx.hub;
        ctx.orchestrator.cfg = ctx.config;
        ctx.orchestrator.sessionId = sessionId;
      }

      // 8. Build found list
      const found = Object.entries(templates)
        .filter(function exists([, v]) { return v; })
        .map(function entry([k]) { return k; });

      return {
        content: [{
          type: 'text',
          text: [
            `Bootstrapped: ${repo}`,
            `Session: ${sessionId}`,
            `Theme: ${theme}`,
            `Backends: ${backends.map(function name(b) { return `${b.name} (${b.provider})`; }).join(', ') || 'none (MCP sampling available)'}`,
            `Review strategy: ${strategy}`,
            `Merge gate: ${config.get('merge.gate')}`,
            found.length ? `Found: ${found.join(', ')}` : '',
            scaffolded.length ? `Scaffolded: ${scaffolded.join(', ')}` : '',
            ensuredLabels.length ? `Labels ensured: ${ensuredLabels.join(', ')}` : ''
          ].filter(Boolean).join('\n')
        }]
      };
    }
  },

  environment: {
    title: 'Environment',
    description: 'Report the detected environment: tmux version, available agent backends, providers, and review strategy.',
    schema: { type: 'object', properties: {} },
    /**
     * @param {object} _args - Tool arguments (none).
     * @param {object} ctx - Execution context.
     * @returns {Promise<object>} Environment report.
     */
    async exec(_args, ctx) {
      const backendRegistry = ctx.backendRegistry;
      await backendRegistry.discover();

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            backends: backendRegistry.available(),
            providers: backendRegistry.providers(),
            tmux: (await import('../../../tmux/src/index.js')).Tmux.available()
          }, null, 2)
        }]
      };
    }
  }
};
