/**
 * Validates and normalizes a raw config object parsed from loreli.yml.
 * Ensures types are correct and unknown keys are stripped.
 *
 * @param {object} raw - Parsed YAML content.
 * @returns {object} Normalized config object with only known keys.
 */
export function validate(raw) {
  if (!raw || typeof raw !== 'object') return {};

  const out = {};

  if (typeof raw.theme === 'string') out.theme = raw.theme;
  if (typeof raw.model === 'string') out.model = raw.model;

  if (Array.isArray(raw.reviewers)) {
    out.reviewers = raw.reviewers.filter(function isString(r) {
      return typeof r === 'string';
    });
  }

  if (raw.merge && typeof raw.merge === 'object') {
    out.merge = {};
    if (typeof raw.merge.method === 'string') out.merge.method = raw.merge.method;
    if (typeof raw.merge.gate === 'string') out.merge.gate = raw.merge.gate;
    if (typeof raw.merge.base === 'string') out.merge.base = raw.merge.base;
  }

  if (raw.timeouts && typeof raw.timeouts === 'object') {
    out.timeouts = {};
    if (typeof raw.timeouts.stall === 'number') out.timeouts.stall = raw.timeouts.stall;
    if (typeof raw.timeouts.shutdown === 'number') out.timeouts.shutdown = raw.timeouts.shutdown;
    if (typeof raw.timeouts.poll === 'number') out.timeouts.poll = raw.timeouts.poll;
  }

  if (raw.log && typeof raw.log === 'object') {
    out.log = {};
    if (typeof raw.log.level === 'string') out.log.level = raw.log.level;
    if (typeof raw.log.maxSize === 'number') out.log.maxSize = raw.log.maxSize;
    if (typeof raw.log.maxFiles === 'number') out.log.maxFiles = raw.log.maxFiles;
  }

  if (raw.labels && typeof raw.labels === 'object') {
    out.labels = {};
    if (typeof raw.labels.track === 'boolean') out.labels.track = raw.labels.track;
    if (Array.isArray(raw.labels.extra)) {
      out.labels.extra = raw.labels.extra.filter(function isString(l) {
        return typeof l === 'string';
      });
    }
  }

  if (raw.tmux && typeof raw.tmux === 'object') {
    out.tmux = {};
    if (typeof raw.tmux.session === 'string') out.tmux.session = raw.tmux.session;
    if (typeof raw.tmux.capture === 'number') out.tmux.capture = raw.tmux.capture;
  }

  return out;
}
