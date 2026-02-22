import { check } from 'loreli/config';

/**
 * Resolve repository context from the shared execution context.
 *
 * Priority order:
 * 1. Runtime `ctx.repo` (set by start/session hydration)
 * 2. Config fallback (`repo` key from loreli.yml or env)
 *
 * @param {object} ctx - Tool execution context.
 * @returns {string|null} Repository slug (`owner/name`) or null.
 */
export function repoOf(ctx) {
  if (ctx?.repo) return ctx.repo;

  const repo = ctx?.config?.get?.('repo') ?? null;
  if (!repo) return null;

  // Validate env/config fallback immediately so tool errors are explicit.
  check.repo(repo);
  if (ctx && typeof ctx === 'object') ctx.repo = repo;
  return repo;
}

/**
 * Resolve a repository from tool arguments with shared fallback behavior.
 *
 * Priority order:
 * 1. Explicit `--repo` argument
 * 2. `repoOf(ctx)` fallback
 *
 * @param {string|undefined} arg - Explicit repo argument from tool input.
 * @param {object} ctx - Tool execution context.
 * @returns {string|null} Repository slug (`owner/name`) or null.
 */
export function select(arg, ctx) {
  if (arg) {
    check.repo(arg);
    if (ctx && typeof ctx === 'object') ctx.repo = arg;
    return arg;
  }

  return repoOf(ctx);
}
