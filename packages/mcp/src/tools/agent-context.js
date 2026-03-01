import { Identity } from 'loreli/identity';

/**
 * Resolve agent context from session storage.
 *
 * Reads the agent's persisted session data using the sessionId and
 * agentName from ctx (hydrated at MCP server startup from env vars).
 * Reconstructs a live Identity instance so hub stamping and label
 * methods work correctly. Throws when context is not available — this
 * means the tool was called from a non-agent MCP client.
 *
 * @param {object} ctx - Execution context with sessionId, agentName, storage.
 * @returns {Promise<{repo: string, identity: Identity, role: string, task: object|null, issue: number|null, paneId: string|null}>}
 * @throws {Error} When agent context is not available.
 */
export async function context(ctx) {
  if (!ctx.sessionId || !ctx.agentName) {
    throw new Error('Agent context not available. This tool can only be called by spawned agents.');
  }

  const data = await ctx.storage.load(ctx.sessionId, ctx.agentName);
  if (!data) {
    throw new Error(`Session data not found for agent "${ctx.agentName}" in session "${ctx.sessionId}".`);
  }

  const raw = data.identity;
  const identity = new Identity({
    name: raw.character ?? raw.name,
    instance: raw.instance ?? 0,
    faction: raw.faction,
    provider: raw.provider,
    model: raw.model,
    theme: raw.theme
  });

  return {
    repo: data.repo,
    identity,
    role: data.role,
    task: data.task ?? null,
    issue: data.claimedIssue ?? data.task?.issue ?? null,
    paneId: data.paneId ?? null
  };
}
