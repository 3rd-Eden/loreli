import { mkdir, writeFile, readFile, readdir, rename } from 'node:fs/promises';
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

    const configPath = join(dir, 'config.json');
    await this.atomic(configPath, JSON.stringify({
      id,
      created: new Date().toISOString(),
      ...config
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
