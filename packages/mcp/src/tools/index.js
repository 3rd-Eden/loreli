import start from './start.js';
import agents from './agents.js';
import work from './work.js';
import status from './status.js';
import hitl from './hitl.js';
import github from './github.js';
import context from './context.js';
import refactor from './refactor.js';

/**
 * All tool definitions aggregated from individual modules.
 *
 * @returns {Record<string, object>} Map of tool name to tool definition.
 */
export function allTools() {
  return { ...start, ...agents, ...work, ...status, ...hitl, ...github, ...context, ...refactor };
}

