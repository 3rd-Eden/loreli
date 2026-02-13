#!/usr/bin/env node

/**
 * Loreli CLI entry point.
 *
 * Uses @mcp-layer/cli to expose a single custom command (`mcp`) that starts
 * the MCP server. All MCP tools, prompts, and resources are automatically
 * exposed as CLI commands by the framework (e.g. `loreli tools list`,
 * `loreli tools bootstrap --repo owner/repo`).
 */

import { loadEnv } from '../packages/config/src/index.js';
import { cli } from '@mcp-layer/cli';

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
    name: 'loreli',
    version: '0.0.0',
    description: 'Agentic team orchestration via GitHub',
    server: 'loreli'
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
    const { Loreli } = await import('../packages/mcp/src/index.js');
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
