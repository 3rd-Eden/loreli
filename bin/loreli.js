#!/usr/bin/env node

/**
 * Loreli CLI entry point.
 *
 * Uses @mcp-layer/cli to expose a single custom command (`mcp`) that starts
 * the MCP server. All MCP tools, prompts, and resources are automatically
 * exposed as CLI commands by the framework (e.g. `loreli tools list`,
 * `loreli tools start --repo owner/repo`).
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'loreli/config';
import { cli } from '@mcp-layer/cli';

/**
 * Error message shown when tmux is missing from PATH.
 *
 * @type {string}
 */
const TMUX_MISSING = [
  'tmux is required to run Loreli.',
  '',
  'Install it and re-run the command:',
  '  macOS (Homebrew): brew install tmux',
  '  Linux (APT): sudo apt install tmux',
  '',
  'If tmux is already installed, run `command -v tmux` to verify PATH.',
  'See README: https://github.com/3rd-Eden/loreli#prerequisites',
].join('\n');

/**
 * Preflight evaluation that ensures tmux is on PATH before the CLI runs.
 *
 * @throws {Error} When tmux is missing from PATH.
 * @returns {void}
 */
(function preflight() {
  try {
    execFileSync('which', ['tmux'], { stdio: 'ignore' });
  } catch {
    throw new Error(TMUX_MISSING);
  }
}());

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));

// Load .env before anything else so GITHUB_TOKEN and other vars are
// available to every subsystem. Silent no-op when no .env file exists.
loadEnv();

/**
 * Build and execute the CLI.
 *
 * @returns {Promise<void>}
 */
async function main() {
  return await cli({
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    server: 'loreli',
    showServers: false
  })
  .command({
    name: 'mcp',
    description: 'Start the MCP server',
    details: 'Starts the Loreli MCP server with stdio transport for client connections.',
    examples: [
      'loreli mcp',
    ]
  }, async function start(argv, { spinner }) {
    const done = spinner('Starting Loreli MCP server');
    const { Loreli } = await import('loreli/mcp');
    const loreli = new Loreli();
    await loreli.start();
    done();
  })
  .render();
}

main().catch(function fatal(err) {
  console.error('loreli:', err.message);
  process.exit(1);
});
