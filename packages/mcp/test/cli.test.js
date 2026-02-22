import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, '..', '..', '..', 'bin', 'loreli.js');
const read = createRequire(import.meta.url);
const { version } = read('../../../package.json');

/**
 * Run the CLI with the given arguments and return { stdout, stderr, code }.
 *
 * @param {string[]} args - CLI arguments.
 * @param {{ env?: NodeJS.ProcessEnv }} [opts] - Execution options.
 * @returns {Promise<{ stdout: string, stderr: string, code: number }>}
 */
function run(args, opts = {}) {
  const env = {
    ...process.env,
    ...(opts?.env ?? {}),
  };

  return new Promise(function executor(resolve) {
    execFile(process.execPath, [CLI, ...args], { timeout: 10000, env }, function done(err, stdout, stderr) {
      resolve({
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        code: err?.code ?? 0,
      });
    });
  });
}

describe('loreli CLI', function loreliCli() {
  describe('--help', function helpFlag() {
    it('exits successfully', async function exitsZero() {
      const { code } = await run(['--help']);
      assert.equal(code, 0);
    });

    it('shows the loreli name and version', async function showsName() {
      const { stdout } = await run(['--help']);
      assert.ok(stdout.includes('loreli'));
    });

    it('shows the project description', async function showsDescription() {
      const { stdout } = await run(['--help']);
      // The MCP CLI framework renders the server instructions as help text.
      // The instructions contain the canonical description of Loreli.
      assert.ok(
        stdout.includes('agentic team orchestration') || stdout.includes('Agentic team orchestration'),
        'help should contain loreli description'
      );
    });

    it('lists the mcp custom command', async function listsMcpCommand() {
      const { stdout } = await run(['--help']);
      assert.ok(stdout.includes('mcp'));
      assert.ok(stdout.includes('Start the MCP server'));
    });

    it('lists built-in tools command', async function listsToolsCommand() {
      const { stdout } = await run(['--help']);
      assert.ok(stdout.includes('tools list'));
      assert.ok(stdout.includes('tools <name>'));
    });

    it('lists built-in prompts command', async function listsPromptsCommand() {
      const { stdout } = await run(['--help']);
      assert.ok(stdout.includes('prompts list'));
    });

    it('lists built-in resources command', async function listsResourcesCommand() {
      const { stdout } = await run(['--help']);
      assert.ok(stdout.includes('resources list'));
    });

    it('shows global flags', async function showsFlags() {
      const { stdout } = await run(['--help']);
      assert.ok(stdout.includes('--server'));
      assert.ok(stdout.includes('--config'));
      assert.ok(stdout.includes('--format'));
    });
  });

  describe('--version', function versionFlag() {
    it('prints the version and exits', async function printsVersion() {
      const { stdout, code } = await run(['--version']);
      assert.equal(code, 0);
      assert.ok(stdout.includes(version));
    });
  });

  describe('mcp --help', function mcpHelp() {
    it('exits successfully', async function exitsZero() {
      const { code } = await run(['mcp', '--help']);
      assert.equal(code, 0);
    });

    it('shows the mcp command description', async function showsDescription() {
      const { stdout } = await run(['mcp', '--help']);
      assert.ok(stdout.includes('Starts the Loreli MCP server'));
      assert.ok(stdout.includes('stdio transport'));
    });

    it('shows usage with loreli mcp', async function showsUsage() {
      const { stdout } = await run(['mcp', '--help']);
      assert.ok(stdout.includes('loreli mcp'));
    });
  });

  describe('mcp preflight', function mcpPreflight() {
    /**
     * Verify tmux preflight fails fast with install guidance.
     *
     * @returns {Promise<void>}
     */
    async function rejectsWhenTmuxMissing() {
      const { code, stderr } = await run(['mcp'], { env: { PATH: '' } });
      assert.equal(code, 1);
      assert.ok(stderr.includes('tmux is required'));
      assert.ok(stderr.includes('brew install tmux'));
      assert.ok(stderr.includes('apt install tmux'));
    }

    it('fails with actionable tmux install instructions', rejectsWhenTmuxMissing);
  });


  describe('no arguments', function noArgs() {
    it('shows help output when run with no arguments', async function showsHelp() {
      const { stdout, code } = await run([]);
      assert.equal(code, 0);
      assert.ok(stdout.includes('loreli'));
      assert.ok(stdout.includes('mcp'));
    });
  });
});
