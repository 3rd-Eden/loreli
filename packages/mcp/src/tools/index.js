import bootstrap from './bootstrap.js';
import agents from './agents.js';
import work from './work.js';
import status from './status.js';
import gate from './gate.js';
import github from './github.js';

/**
 * All tool definitions aggregated from individual modules.
 *
 * @returns {Record<string, object>} Map of tool name to tool definition.
 */
export function allTools() {
  return { ...bootstrap, ...agents, ...work, ...status, ...gate, ...github };
}

