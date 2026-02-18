import { mkdir, writeFile, readFile, readdir, rename, rm, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Persistent session storage for detached agents.
 *
 * Writes session and agent state to ~/.loreli/ (or LORELI_HOME)
 * so agents survive orchestrator shutdown and can be reconnected.
 *
 * Directory layout:
 * ```
 * ~/.loreli/sessions/<id>/
 *   config.json
 *   agents/
 *     optimus-0.json
 *     megatron-0.json
 *   registry.json
 * ```
 */
export class Storage {
  /**
   * @param {object} [opts]
   * @param {string} [opts.home] - Override the base directory.
   */
  constructor(opts = {}) {
    /** @type {string} Base storage directory. */
    this.home = opts.home ?? process.env.LORELI_HOME ?? join(homedir(), '.loreli');
  }

  /**
   * Initialize a session directory.
   *
   * @param {string} id - Session ID.
   * @param {object} [config] - Session config to persist.
   * @returns {Promise<string>} The session ID.
   */
  async init(id, config = {}) {
    const dir = this.sessionDir(id);
    await mkdir(join(dir, 'agents'), { recursive: true });
    await mkdir(join(dir, 'logs'), { recursive: true });

    const safe = { ...config };
    if (safe.github) {
      safe.github = { ...safe.github };
      delete safe.github.token;
    }

    const configPath = join(dir, 'config.json');
    await this.atomic(configPath, JSON.stringify({
      id,
      created: new Date().toISOString(),
      ...safe
    }, null, 2));

    return id;
  }

  /**
   * Save agent state to disk.
   *
   * @param {string} sessionId - Session ID.
   * @param {string} agentName - Agent identity name.
   * @param {object} data - Agent state data.
   * @returns {Promise<void>}
   */
  async save(sessionId, agentName, data) {
    const filePath = join(this.sessionDir(sessionId), 'agents', `${agentName}.json`);
    await this.atomic(filePath, JSON.stringify(data, null, 2));
  }

  /**
   * Load agent state from disk.
   *
   * @param {string} sessionId - Session ID.
   * @param {string} agentName - Agent identity name.
   * @returns {Promise<object>} Parsed agent state data.
   */
  async load(sessionId, agentName) {
    const filePath = join(this.sessionDir(sessionId), 'agents', `${agentName}.json`);
    try {
      const content = await readFile(filePath, 'utf8');
      return JSON.parse(content);
    } catch {
      return null;
    }
  }

  /**
   * List all agent files in a session.
   *
   * @param {string} sessionId - Session ID.
   * @returns {Promise<string[]>} Array of agent names.
   */
  async agents(sessionId) {
    const dir = join(this.sessionDir(sessionId), 'agents');
    try {
      const files = await readdir(dir);
      return files.filter(function isJson(f) { return f.endsWith('.json'); })
        .map(function stripExt(f) { return f.replace('.json', ''); });
    } catch {
      return [];
    }
  }

  /**
   * List all session IDs.
   *
   * @returns {Promise<string[]>} Array of session ID strings.
   */
  async sessions() {
    const dir = join(this.home, 'sessions');
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  }

  /**
   * Get the directory path for a session.
   *
   * @param {string} id - Session ID.
   * @returns {string} Absolute path to the session directory.
   */
  sessionDir(id) {
    return join(this.home, 'sessions', id);
  }

  /**
   * Remove a single session and all its contents.
   *
   * @param {string} id - Session ID to remove.
   * @returns {Promise<void>}
   */
  async remove(id) {
    await rm(this.sessionDir(id), { recursive: true, force: true });
  }

  /**
   * Prune sessions older than a given age.
   *
   * Reads each session's `config.json` for the `created` timestamp.
   * Sessions older than `maxAge` milliseconds are removed. Sessions
   * with missing or unparseable config are treated as stale and pruned.
   *
   * @param {number} maxAge - Maximum age in milliseconds.
   * @returns {Promise<string[]>} IDs of pruned sessions.
   */
  async prune(maxAge) {
    const ids = await this.sessions();
    const now = Date.now();
    const pruned = [];

    for (const id of ids) {
      let created = 0;
      try {
        const raw = await readFile(join(this.sessionDir(id), 'config.json'), 'utf8');
        const config = JSON.parse(raw);
        created = new Date(config.created).getTime();
      } catch {
        // Missing or invalid config — treat as infinitely old
      }

      if (now - created > maxAge) {
        await this.remove(id);
        pruned.push(id);
      }
    }

    return pruned;
  }

  /**
   * Remove known stray files from the loreli home root.
   *
   * Files like `mcp-ready` can end up at the home root level when
   * the MCP server's cwd happens to be `~/.loreli`. This sweeps
   * only files from a known allowlist — directories and unknown
   * files are left untouched.
   *
   * @returns {Promise<string[]>} Names of removed files.
   */
  async sweep() {
    const STRAYS = ['mcp-ready'];
    const removed = [];

    for (const name of STRAYS) {
      const path = join(this.home, name);
      try {
        const s = await stat(path);
        if (!s.isFile()) continue;
        await unlink(path);
        removed.push(name);
      } catch {
        // File doesn't exist — nothing to sweep
      }
    }

    return removed;
  }

  /**
   * Write a file atomically (temp file + rename).
   *
   * @param {string} filePath - Target file path.
   * @param {string} content - File content.
   * @returns {Promise<void>}
   */
  async atomic(filePath, content) {
    const tmp = `${filePath}.tmp`;
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, filePath);
  }
}
