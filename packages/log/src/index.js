import winston from 'winston';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Module-level state for the logging subsystem.
 * `home` is the base directory for log files (~/.loreli/ by default).
 * `session` is the active session ID (set via bind()).
 * `loggers` caches loggers by package name.
 */
let home = process.env.LORELI_HOME ?? join(homedir(), '.loreli');
let session = null;
let bound = false;

/** @type {object|null} loreli/config instance, set via bind(). */
let cfg = null;

const loggers = new Map();
const agentLoggers = new Map();

/**
 * Resolve the effective max file size in bytes.
 * Delegates to loreli/config if bound, else hardcoded default.
 *
 * @returns {number}
 */
function effectiveMaxSize() {
  return cfg?.get?.('log.maxSize') ?? 10 * 1024 * 1024;
}

/**
 * Resolve the effective max files count.
 * Delegates to loreli/config if bound, else hardcoded default.
 *
 * @returns {number}
 */
function effectiveMaxFiles() {
  return cfg?.get?.('log.maxFiles') ?? 3;
}

/**
 * Resolve the effective log level for file transports.
 * Delegates to loreli/config if bound, else env > hardcoded default.
 *
 * @returns {string}
 */
function effectiveLevel() {
  return cfg?.get?.('log.level') ?? process.env.LORELI_LOG_LEVEL ?? 'debug';
}

/**
 * Create the JSON format used for file transports.
 *
 * @returns {winston.Logform.Format} JSON format with timestamp.
 */
function fileFormat() {
  return winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  );
}

/**
 * Ensure a directory exists, creating it recursively if needed.
 *
 * @param {string} dir - Directory path.
 */
function ensure(dir) {
  mkdirSync(dir, { recursive: true });
}

/**
 * Get the logs directory path for the current session.
 *
 * @returns {string|null} Logs directory or null if no session is bound.
 */
function logsDir() {
  if (!session) return null;
  return join(home, 'sessions', session, 'logs');
}

/**
 * Create the pre-session fallback file transport.
 * Writes to `~/.loreli/loreli.log` before a session is bound.
 *
 * @returns {winston.transports.FileTransportInstance} File transport.
 */
function fallbackTransport() {
  ensure(home);
  return new winston.transports.File({
    filename: join(home, 'loreli.log'),
    format: fileFormat(),
    level: effectiveLevel(),
    maxsize: effectiveMaxSize(),
    maxFiles: effectiveMaxFiles()
  });
}

/**
 * Add the appropriate file transport to a logger after bind().
 * When a session is active, writes to the session's orchestrator log.
 * Otherwise falls back to `home/loreli.log`.
 *
 * @param {winston.Logger} log - The winston logger to augment.
 */
function addBoundTransport(log) {
  const dir = logsDir();
  if (!dir) {
    // No session — add fallback transport at current home
    ensure(home);
    log.add(new winston.transports.File({
      filename: join(home, 'loreli.log'),
      format: fileFormat(),
      level: effectiveLevel(),
      maxsize: effectiveMaxSize(),
      maxFiles: effectiveMaxFiles()
    }));
    return;
  }

  ensure(dir);
  log.add(new winston.transports.File({
    filename: join(dir, 'orchestrator.log'),
    format: fileFormat(),
    level: effectiveLevel(),
    maxsize: effectiveMaxSize(),
    maxFiles: effectiveMaxFiles()
  }));
}

/**
 * Create a per-agent file-only logger that writes to a dedicated log file.
 *
 * @param {string} name - Agent identity name (e.g. 'optimus-0').
 * @param {string} pkg - Package name for the logger's defaultMeta.
 * @returns {winston.Logger} A logger writing to the agent's log file.
 */
function createAgentLogger(name, pkg) {
  const dir = logsDir();
  const transports = [fallbackTransport()];

  if (dir) {
    ensure(dir);
    transports.push(new winston.transports.File({
      filename: join(dir, `${name}.log`),
      format: fileFormat(),
      level: effectiveLevel(),
      maxsize: effectiveMaxSize(),
      maxFiles: effectiveMaxFiles()
    }));
  }

  return winston.createLogger({
    level: effectiveLevel(),
    defaultMeta: { package: pkg, agent: name },
    transports
  });
}

/**
 * Create or retrieve a logger scoped to a package name.
 *
 * All output goes to file only — no console transports — so stdout
 * and stderr stay clean for protocols like MCP stdio.
 *
 * Before `bind()`, logs write to `~/.loreli/loreli.log`.
 * After `bind()`, a session-scoped transport is added that writes to
 * `~/.loreli/sessions/<session>/logs/orchestrator.log`.
 *
 * @param {string} pkg - The package name (e.g. 'agent', 'hub', 'mcp').
 * @returns {object} A logger with info/warn/error/debug methods and an agent() factory.
 */
export function logger(pkg) {
  if (loggers.has(pkg)) return loggers.get(pkg);

  const log = winston.createLogger({
    level: effectiveLevel(),
    defaultMeta: { package: pkg },
    transports: [fallbackTransport()]
  });

  // Attach bound transport if already bound
  if (bound) addBoundTransport(log);

  /**
   * Create a per-agent sub-logger that writes to a dedicated log file.
   *
   * @param {string} name - Agent identity name (e.g. 'optimus-0').
   * @returns {object} A logger with info/warn/error/debug methods.
   */
  log.agent = function agent(name) {
    const key = `${pkg}:${name}`;
    if (agentLoggers.has(key)) return agentLoggers.get(key);

    const agentLog = createAgentLogger(name, pkg);
    agentLoggers.set(key, agentLog);
    return agentLog;
  };

  loggers.set(pkg, log);
  return log;
}

/**
 * Bind the logging subsystem to a session, home directory, and/or config.
 *
 * After binding, all existing loggers gain an additional file transport.
 * When a session is provided, it writes to the session's logs directory.
 * Without a session, it writes to `home/loreli.log`. New loggers created
 * after bind() also receive the bound transport automatically.
 *
 * Log settings (level, maxSize, maxFiles) are resolved through the config
 * instance's full resolution chain: overrides > loreli.yml > env > defaults.
 *
 * @param {object} opts - Bind options.
 * @param {string} [opts.session] - Session ID for log file path.
 * @param {string} [opts.home] - Override the base directory (~/.loreli/).
 * @param {object} [opts.config] - loreli/config instance with a get() method.
 */
export function bind(opts = {}) {
  if (opts.home) home = opts.home;
  if (opts.session) session = opts.session;
  if (opts.config) cfg = opts.config;
  bound = true;

  // Add file transports to all existing loggers
  for (const log of loggers.values()) {
    addBoundTransport(log);
  }
}

/**
 * Reset the logging subsystem. Clears all cached loggers and state.
 * Primarily used in tests to ensure a clean slate between runs.
 */
export function reset() {
  // Close all transports to prevent file handle leaks
  for (const log of loggers.values()) {
    log.close();
  }
  for (const log of agentLoggers.values()) {
    log.close();
  }

  loggers.clear();
  agentLoggers.clear();
  session = null;
  bound = false;
  cfg = null;
  home = process.env.LORELI_HOME ?? join(homedir(), '.loreli');
}
