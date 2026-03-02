import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { BackendRegistry } from '../src/backends/index.js';
import { discover } from '../src/discover.js';
import { CliAgent } from '../src/cli.js';
import { Config } from 'loreli/config';

/**
 * Start an HTTP server and return base URL.
 *
 * @param {Function} handler - Node HTTP request handler.
 * @returns {Promise<{server: import('node:http').Server, baseUrl: string}>}
 */
async function startServer(handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`
  };
}

/**
 * Stop an HTTP server.
 *
 * @param {import('node:http').Server} server - Server instance.
 * @returns {Promise<void>}
 */
async function stopServer(server) {
  await new Promise(function close(resolve, reject) {
    server.close(function done(err) {
      if (err) return reject(err);
      resolve();
    });
  });
}

/**
 * Temporarily set environment variables.
 *
 * @param {Record<string, string|undefined>} values - Env values to set.
 * @returns {() => void} Restore callback.
 */
function setEnv(values) {
  const previous = new Map();
  for (const key of Object.keys(values)) {
    previous.set(key, process.env[key]);
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  return function restoreEnv() {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/**
 * Create a backend registry with discovered backend entries.
 *
 * @param {string[]} names - Backend names.
 * @returns {BackendRegistry} Registry with discovered entries.
 */
function registryWith(names) {
  const registry = new BackendRegistry();
  for (const name of names) {
    const provider = name === 'claude' ? 'anthropic' : (name === 'codex' ? 'openai' : 'multi');
    registry.discovered.set(name, { name, provider, binary: name });
  }
  return registry;
}

/**
 * Send JSON response.
 *
 * @param {import('node:http').ServerResponse} res - HTTP response.
 * @param {number} status - Status code.
 * @param {object} body - JSON response body.
 */
function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

/**
 * Delay helper.
 *
 * @param {number} ms - Milliseconds to wait.
 * @returns {Promise<void>}
 */
async function delay(ms) {
  await new Promise(function wait(resolve) {
    setTimeout(resolve, ms);
  });
}

describe('loreli/agent discovery + oneshot', function discoveryAndOneshot() {
  it('discovers codex models from /v1/models without creating /v1/v1/models', async function noDoubleV1() {
    const paths = [];
    const auth = [];

    function handler(req, res) {
      paths.push(req.url);
      auth.push(req.headers.authorization);
      if (req.url === '/v1/models') {
        sendJson(res, 200, {
          data: [{ id: 'gpt-5-mini' }]
        });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    }

    const { server, baseUrl } = await startServer(handler);
    const restore = setEnv({
      OPENAI_BASE_URL: `${baseUrl}/v1`,
      OPENAI_API_KEY: 'openai-key',
      ANTHROPIC_BASE_URL: undefined,
      ANTHROPIC_API_KEY: undefined
    });

    try {
      const registry = registryWith(['codex']);
      const result = await discover(registry);
      assert.ok(result.get('codex'));
      assert.ok(paths.includes('/v1/models'), 'should query /v1/models');
      assert.ok(!paths.includes('/v1/v1/models'), 'should never query /v1/v1/models');
      assert.ok(auth.includes('Bearer openai-key'));
    } finally {
      restore();
      await stopServer(server);
    }
  });

  it('requires auth when proxy endpoint returns 401 without key', async function requiresAuth() {
    function handler(req, res) {
      if (req.headers.authorization !== 'Bearer good-key') {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      if (req.url === '/v1/models') {
        sendJson(res, 200, { data: [{ id: 'gpt-5-mini' }] });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    }

    const { server, baseUrl } = await startServer(handler);
    const registry = registryWith(['codex']);

    const restoreFail = setEnv({
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: undefined
    });
    try {
      const missingKey = await discover(registry);
      assert.equal(missingKey.has('codex'), false);
    } finally {
      restoreFail();
    }

    const restorePass = setEnv({
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: 'good-key'
    });
    try {
      const withKey = await discover(registry);
      assert.ok(withKey.get('codex'));
    } finally {
      restorePass();
      await stopServer(server);
    }
  });

  it('does not suppress codex after claude fails on shared proxy URL', async function sharedUrlFallback() {
    let requests = 0;
    let authorized = 0;

    function handler(req, res) {
      requests++;
      if (req.headers.authorization === 'Bearer codex-key') {
        authorized++;
        sendJson(res, 200, { data: [{ id: 'gpt-5-mini' }] });
        return;
      }
      sendJson(res, 401, { error: 'unauthorized' });
    }

    const { server, baseUrl } = await startServer(handler);
    const config = new Config();
    config.file = {
      backends: {
        claude: {
          env: {
            ANTHROPIC_BASE_URL: baseUrl
          }
        },
        codex: {
          env: {
            OPENAI_BASE_URL: baseUrl,
            OPENAI_API_KEY: 'codex-key'
          }
        }
      }
    };

    const restore = setEnv({
      OPENAI_BASE_URL: undefined,
      OPENAI_API_KEY: undefined,
      ANTHROPIC_BASE_URL: undefined,
      ANTHROPIC_API_KEY: undefined
    });

    try {
      const registry = registryWith(['claude', 'codex']);
      const result = await discover(registry, { config });
      assert.ok(result.get('codex'), 'codex should still attempt discovery and succeed');
      assert.ok(requests >= 2, 'should attempt multiple requests across backends');
      assert.ok(authorized >= 1, 'should eventually send authorized request');
    } finally {
      restore();
      await stopServer(server);
    }
  });

  it('uses config env overrides before process env for discovery', async function configPrecedence() {
    let badHits = 0;
    let goodHits = 0;

    function badHandler(_req, res) {
      badHits++;
      sendJson(res, 404, { error: 'wrong endpoint' });
    }

    function goodHandler(req, res) {
      goodHits++;
      if (req.headers.authorization !== 'Bearer good-key') {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      sendJson(res, 200, { data: [{ id: 'gpt-5-mini' }] });
    }

    const bad = await startServer(badHandler);
    const good = await startServer(goodHandler);

    const config = new Config();
    config.file = {
      backends: {
        codex: {
          env: {
            OPENAI_BASE_URL: good.baseUrl,
            OPENAI_API_KEY: 'good-key'
          }
        }
      }
    };

    const restore = setEnv({
      OPENAI_BASE_URL: bad.baseUrl,
      OPENAI_API_KEY: 'bad-key'
    });

    try {
      const registry = registryWith(['codex']);
      const result = await discover(registry, { config });
      assert.ok(result.get('codex'));
      assert.equal(goodHits > 0, true, 'should hit config override endpoint');
      assert.equal(badHits, 0, 'should not hit process.env endpoint');
    } finally {
      restore();
      await stopServer(bad.server);
      await stopServer(good.server);
    }
  });

  it('keeps all IDs and builds provider-aware tiers from proxy models', async function providerAndTierMap() {
    function handler(_req, res) {
      sendJson(res, 200, {
        data: [
          { id: 'gpt-5-mini' },
          { id: 'claude-haiku-4-5-20251001' },
          { id: 'unknown-custom-model' }
        ]
      });
    }

    const { server, baseUrl } = await startServer(handler);
    const restore = setEnv({
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: 'openai-key'
    });

    try {
      const registry = registryWith(['codex']);
      const result = await discover(registry);
      const codex = result.get('codex');
      assert.ok(codex, 'codex discovery should exist');

      const ids = codex.models.map(function id(m) { return m.id; });
      assert.ok(ids.includes('unknown-custom-model'), 'validate list should keep unknown IDs');
      assert.equal(codex.tiers.fast.openai, 'gpt-5-mini');
      assert.equal(codex.tiers.fast.anthropic, 'claude-haiku-4-5-20251001');
    } finally {
      restore();
      await stopServer(server);
    }
  });

  it('oneshot falls back from first backend to second backend', async function oneshotFallback() {
    let firstCalls = 0;
    let secondCalls = 0;

    class FirstBackend {
      static async oneshot() {
        firstCalls++;
        throw new Error('first failed');
      }
    }

    class SecondBackend {
      static async oneshot() {
        secondCalls++;
        return 'ok';
      }
    }

    const registry = new BackendRegistry();
    registry.backends.set('first', { cls: FirstBackend, provider: 'openai' });
    registry.backends.set('second', { cls: SecondBackend, provider: 'openai' });
    registry.discovered.set('first', { name: 'first', provider: 'openai', binary: 'first' });
    registry.discovered.set('second', { name: 'second', provider: 'openai', binary: 'second' });
    registry.models.set('first', { models: [], tiers: {} });
    registry._discoveredOnce = true;

    const result = await registry.oneshot('hello');
    assert.equal(result, 'ok');
    assert.equal(firstCalls, 1);
    assert.equal(secondCalls, 1);
  });

  it('oneshot throws the last error when all backends fail', async function oneshotAllFail() {
    class FirstBackend {
      static async oneshot() {
        throw new Error('first failed');
      }
    }

    class SecondBackend {
      static async oneshot() {
        throw new Error('second failed');
      }
    }

    const registry = new BackendRegistry();
    registry.backends.set('first', { cls: FirstBackend, provider: 'openai' });
    registry.backends.set('second', { cls: SecondBackend, provider: 'openai' });
    registry.discovered.set('first', { name: 'first', provider: 'openai', binary: 'first' });
    registry.discovered.set('second', { name: 'second', provider: 'openai', binary: 'second' });
    registry.models.set('first', { models: [], tiers: {} });
    registry._discoveredOnce = true;

    await assert.rejects(
      function rejectAll() { return registry.oneshot('hello'); },
      function hasLastError(err) {
        return err.message === 'second failed';
      }
    );
  });

  it('oneshot runs discovery once under concurrent calls', async function oneshotDiscoveryLock() {
    let discoverCalls = 0;
    let oneshotCalls = 0;

    class StableBackend {
      static async oneshot() {
        oneshotCalls++;
        return 'stable';
      }
    }

    const registry = new BackendRegistry();
    registry.discover = async function discoverOnce() {
      discoverCalls++;
      await delay(30);
      registry.backends.set('stable', { cls: StableBackend, provider: 'openai' });
      registry.discovered.set('stable', { name: 'stable', provider: 'openai', binary: 'stable' });
      registry.models.set('stable', { models: [], tiers: {} });
      registry._discoveredOnce = true;
    };

    const results = await Promise.all([
      registry.oneshot('a'),
      registry.oneshot('b')
    ]);

    assert.deepEqual(results, ['stable', 'stable']);
    assert.equal(discoverCalls, 1, 'discovery should be locked to one call');
    assert.equal(oneshotCalls, 2);
  });

  it('CliAgent._exec surfaces structured failure fields', async function execDiagnostics() {
    await assert.rejects(
      function execFailure() {
        return CliAgent._exec(
          'node',
          ['-e', 'process.stderr.write("boom"); process.exit(2)'],
          {},
          5000
        );
      },
      function hasFields(err) {
        return /code=2/.test(err.message)
          && /signal=/.test(err.message)
          && /killed=/.test(err.message)
          && /boom/.test(err.message)
          && err.cause instanceof Error;
      }
    );
  });
});
