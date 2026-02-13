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
 * Resolve the effective console log level.
 * Delegates to loreli/config if bound, else env > hardcoded default.
 *
 * @returns {string}
 */
function effectiveLevel() {
  return cfg?.get?.('log.level') ?? process.env.LORELI_LOG_LEVEL ?? 'info';
}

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
 * Create the console-only winston format shared by all loggers.
 *
 * @returns {winston.Logform.Format} Combined format with timestamp and printf.
 */
function consoleFormat() {
  return winston.format.combine(
    winston.format.colorize(),
    winston.format.timestamp({ format: 'HH:mm:ss' }),
    winston.format.printf(function formatLine(info) {
      const pkg = info.package ? `[${info.package}]` : '';
      const agent = info.agent ? `(${info.agent})` : '';
      return `${info.timestamp} ${info.level} ${pkg}${agent} ${info.message}`;
    })
  );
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
 * Add file transports to a logger after bind() has been called.
 * Writes to the orchestrator log in the session's logs directory.
 *
 * @param {winston.Logger} log - The winston logger to augment.
 */
function addFileTransport(log) {
  const dir = logsDir();
  if (!dir) {
    // Pre-session fallback: write to home/loreli.log
    ensure(home);
    log.add(new winston.transports.File({
      filename: join(home, 'loreli.log'),
      format: fileFormat(),
      level: 'debug',
      maxsize: effectiveMaxSize(),
      maxFiles: effectiveMaxFiles()
    }));
    return;
  }

  ensure(dir);
  log.add(new winston.transports.File({
    filename: join(dir, 'orchestrator.log'),
    format: fileFormat(),
    level: 'debug',
    maxsize: effectiveMaxSize(),
    maxFiles: effectiveMaxFiles()
  }));
}

/**
 * Create a per-agent file transport that writes to a dedicated log file.
 *
 * @param {string} name - Agent identity name (e.g. 'optimus-0').
 * @returns {winston.Logger} A child logger writing to the agent's log file.
 */
function createAgentLogger(name, pkg) {
  const dir = logsDir();
  const transports = [
    new winston.transports.Console({
      format: consoleFormat(),
      level: effectiveLevel()
    })
  ];

  if (dir) {
    ensure(dir);
    transports.push(new winston.transports.File({
      filename: join(dir, `${name}.log`),
      format: fileFormat(),
      level: 'debug',
      maxsize: effectiveMaxSize(),
      maxFiles: effectiveMaxFiles()
    }));
  }

  return winston.createLogger({
    level: 'debug',
    defaultMeta: { package: pkg, agent: name },
    transports
  });
}

/**
 * Create or retrieve a logger scoped to a package name.
 *
 * Before `bind()` is called, only the console transport is active.
 * After `bind()`, a file transport is added that writes JSON to
 * `~/.loreli/sessions/<session>/logs/orchestrator.log`.
 *
 * @param {string} pkg - The package name (e.g. 'agent', 'hub', 'server').
 * @returns {object} A logger with info/warn/error/debug methods and an agent() factory.
 */
export function logger(pkg) {
  if (loggers.has(pkg)) return loggers.get(pkg);

  const log = winston.createLogger({
    level: 'debug',
    defaultMeta: { package: pkg },
    transports: [
      new winston.transports.Console({
        format: consoleFormat(),
        level: effectiveLevel()
      })
    ]
  });

  // Attach file transport if already bound
  if (bound) addFileTransport(log);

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
 * Bind the logging subsystem to a session and/or home directory.
 *
 * After binding, all existing loggers gain a file transport that writes
 * to the session's logs directory. New loggers created after bind()
 * also get the file transport automatically.
 *
 * If only `home` is provided (no session), logs go to `<home>/loreli.log`
 * as a pre-session fallback.
 *
 * @param {object} opts - Bind options.
 * @param {string} [opts.session] - Session ID for log file path.
 * @param {string} [opts.home] - Override the base directory (~/.loreli/).
 */
/**
 * Bind the logging subsystem to a session, home directory, and/or config.
 *
 * After binding, all existing loggers gain a file transport that writes
 * to the session's logs directory. New loggers created after bind()
 * also get the file transport automatically.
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
    addFileTransport(log);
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
