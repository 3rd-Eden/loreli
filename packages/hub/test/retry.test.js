/**
 * Retry behavior tests for GitHubHub's request hook.
 *
 * Uses a real HTTP server to simulate GitHub API responses, exercising
 * the actual retry logic in the Octokit hook — no mocks, no stubs.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { GitHubHub } from '../src/github.js';

/**
 * Start a local HTTP server that returns controlled status codes.
 * Each call to the server pops the next response from the queue.
 * When the queue is empty, returns 200 with an empty JSON array.
 *
 * @param {Array<{status: number, body?: string, headers?: object}>} queue - Response queue.
 * @returns {Promise<{url: string, server: import('node:http').Server, requests: Array<{method: string, url: string}>}>}
 */
function fakeGitHub(queue) {
  const requests = [];
  return new Promise(function start(resolve) {
    const server = createServer(function handler(req, res) {
      requests.push({ method: req.method, url: req.url });

      let body = '';
      req.on('data', function chunk(d) { body += d; });
      req.on('end', function done() {
        const next = queue.shift();
        const status = next?.status ?? 200;
        const headers = { 'content-type': 'application/json', ...(next?.headers ?? {}) };
        const responseBody = next?.body ?? '[]';

        res.writeHead(status, headers);
        res.end(responseBody);
      });
    });

    server.listen(0, '127.0.0.1', function ready() {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, server, requests });
    });
  });
}

/**
 * Create a GitHubHub pointed at a local test server.
 *
 * @param {string} baseUrl - Local server URL.
 * @returns {GitHubHub} Hub with all real retry logic, pointed at fake server.
 */
function hub(baseUrl) {
  const h = new GitHubHub({ token: 'ghp_test' });
  h.client.request = h.client.request.defaults({ baseUrl });
  return h;
}

describe('GitHubHub retry behavior', function retrySuite() {
  describe('#server-errors', function serverErrors() {
    it('retries on 500 and succeeds on subsequent attempt', async function retries500() {
      const { url, server, requests } = await fakeGitHub([
        { status: 500, body: '{"message":"Internal Server Error"}' },
        { status: 200, body: '[{"number":1,"title":"ok","state":"open","body":"","labels":[],"html_url":""}]' }
      ]);

      try {
        const h = hub(url);
        const result = await h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' });
        assert.equal(requests.length, 2, 'should retry once after 500');
        assert.equal(result.data[0].title, 'ok');
      } finally {
        server.close();
      }
    });

    it('retries on 502 and succeeds on subsequent attempt', async function retries502() {
      const { url, server, requests } = await fakeGitHub([
        { status: 502, body: '{"message":"Bad Gateway"}' },
        { status: 200, body: '[]' }
      ]);

      try {
        const h = hub(url);
        await h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' });
        assert.equal(requests.length, 2, 'should retry once after 502');
      } finally {
        server.close();
      }
    });

    it('retries on 503 and succeeds on subsequent attempt', async function retries503() {
      const { url, server, requests } = await fakeGitHub([
        { status: 503, body: '{"message":"Service Unavailable"}' },
        { status: 200, body: '[]' }
      ]);

      try {
        const h = hub(url);
        await h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' });
        assert.equal(requests.length, 2, 'should retry once after 503');
      } finally {
        server.close();
      }
    });

    it('exhausts retries then throws on persistent 500', async function exhaustsRetries() {
      const { url, server, requests } = await fakeGitHub([
        { status: 500, body: '{"message":"down"}' },
        { status: 500, body: '{"message":"down"}' },
        { status: 500, body: '{"message":"down"}' },
        { status: 500, body: '{"message":"down"}' },
        { status: 500, body: '{"message":"down"}' }
      ]);

      try {
        const h = hub(url);
        await assert.rejects(
          () => h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' }),
          function check(err) { return err.status === 500; }
        );
        assert.ok(requests.length > 1, 'should attempt more than once before giving up');
        assert.ok(requests.length <= 5, 'should not exceed MAX_RETRIES + 1 attempts');
      } finally {
        server.close();
      }
    });

    it('does not retry on 404', async function noRetry404() {
      const { url, server, requests } = await fakeGitHub([
        { status: 404, body: '{"message":"Not Found"}' }
      ]);

      try {
        const h = hub(url);
        await assert.rejects(
          () => h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' }),
          function check(err) { return err.status === 404; }
        );
        assert.equal(requests.length, 1, 'should not retry 404');
      } finally {
        server.close();
      }
    });

    it('does not retry on 422', async function noRetry422() {
      const { url, server, requests } = await fakeGitHub([
        { status: 422, body: '{"message":"Unprocessable Entity"}' }
      ]);

      try {
        const h = hub(url);
        await assert.rejects(
          () => h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' }),
          function check(err) { return err.status === 422; }
        );
        assert.equal(requests.length, 1, 'should not retry 422');
      } finally {
        server.close();
      }
    });
  });

  describe('#429-existing', function existing429() {
    it('retries on 429 with retry-after header', async function retries429() {
      const { url, server, requests } = await fakeGitHub([
        { status: 429, body: '{"message":"rate limited"}', headers: { 'retry-after': '0' } },
        { status: 200, body: '[]' }
      ]);

      try {
        const h = hub(url);
        await h.client.request('GET /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r' });
        assert.equal(requests.length, 2, 'should retry once after 429');
      } finally {
        server.close();
      }
    });
  });
});
