import ms from 'ms';

/**
 * Valid merge methods supported by GitHub.
 * @type {Set<string>}
 */
const MERGE_METHODS = new Set(['merge', 'squash', 'rebase']);

/**
 * Pattern for valid "owner/name" repository format.
 * @type {RegExp}
 */
const REPO_RE = /^[^/]+\/[^/]+$/;

/**
 * Validates and normalizes a raw config object parsed from loreli.yml.
 * Ensures types are correct and unknown keys are stripped.
 *
 * Duration fields accept both human-readable strings ('10m', '3d')
 * and raw millisecond numbers. All are normalized to milliseconds.
 *
 * @param {object} raw - Parsed YAML content.
 * @returns {object} Normalized config object with only known keys.
 */
export function validate(raw) {
  if (!raw || typeof raw !== 'object') return {};

  const out = {};

  if (typeof raw.repo === 'string' && REPO_RE.test(raw.repo)) out.repo = raw.repo;

  if (typeof raw.theme === 'string') {
    out.theme = raw.theme;
  } else if (Array.isArray(raw.theme)) {
    const valid = raw.theme.filter(function isString(t) { return typeof t === 'string'; });
    if (valid.length) out.theme = valid.length === 1 ? valid[0] : valid;
  }

  if (typeof raw.model === 'string') out.model = raw.model;

  if (Array.isArray(raw.reviewers)) {
    out.reviewers = raw.reviewers.filter(function isString(r) {
      return typeof r === 'string';
    });
  }

  if (raw.merge && typeof raw.merge === 'object') {
    out.merge = {};
    if (typeof raw.merge.method === 'string' && MERGE_METHODS.has(raw.merge.method)) out.merge.method = raw.merge.method;
    if (typeof raw.merge.base === 'string') out.merge.base = raw.merge.base;

    if (typeof raw.merge.hitl === 'boolean') {
      out.merge.hitl = raw.merge.hitl;
    } else if (raw.merge.gate === 'human') {
      out.merge.hitl = true;
    } else if (typeof raw.merge.gate === 'string') {
      out.merge.hitl = false;
    }
  }

  if (raw.pr && typeof raw.pr === 'object') {
    const pr = {};

    if (raw.pr.validation && typeof raw.pr.validation === 'object') {
      const validation = {};
      if (typeof raw.pr.validation.command === 'string') {
        validation.command = raw.pr.validation.command;
      }
      if (Object.keys(validation).length) pr.validation = validation;
    }

    if (raw.pr.selfReview && typeof raw.pr.selfReview === 'object') {
      const selfReview = {};
      if (typeof raw.pr.selfReview.enabled === 'boolean') {
        selfReview.enabled = raw.pr.selfReview.enabled;
      }
      if (Object.keys(selfReview).length) pr.selfReview = selfReview;
    }

    if (Object.keys(pr).length) out.pr = pr;
  }

  if (raw.hitl && typeof raw.hitl === 'object') {
    out.hitl = {};
    if (raw.hitl.timeout === null) {
      out.hitl.timeout = null;
    } else {
      const v = raw.hitl.timeout;
      try { out.hitl.timeout = typeof v === 'number' ? v : ms(v); } catch { /* invalid — falls to default */ }
    }
  }

  if (raw.timeouts && typeof raw.timeouts === 'object') {
    out.timeouts = {};
    for (const key of ['stall', 'shutdown', 'poll', 'rapidDeath']) {
      const v = raw.timeouts[key];
      if (v == null) continue;
      try { out.timeouts[key] = typeof v === 'number' ? v : ms(v); } catch { /* invalid — falls to default */ }
    }
    if (typeof raw.timeouts.nudge === 'boolean') out.timeouts.nudge = raw.timeouts.nudge;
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

  if (raw.watch && typeof raw.watch === 'object') {
    out.watch = {};
    const v = raw.watch.interval;
    if (v != null) {
      try { out.watch.interval = typeof v === 'number' ? v : ms(v); } catch { /* invalid — falls to default */ }
    }
    if (typeof raw.watch.maxRounds === 'number') out.watch.maxRounds = raw.watch.maxRounds;
    if (typeof raw.watch.maxClaims === 'number' && raw.watch.maxClaims > 0) out.watch.maxClaims = raw.watch.maxClaims;
  }

  if (raw.review && typeof raw.review === 'object') {
    out.review = {};
    if (typeof raw.review.skipRiskAssessment === 'boolean') {
      out.review.skipRiskAssessment = raw.review.skipRiskAssessment;
    }
  }

  if (raw.scaling && typeof raw.scaling === 'object') {
    out.scaling = {};
    if (typeof raw.scaling.maxAgents === 'number') out.scaling.maxAgents = raw.scaling.maxAgents;
    if (typeof raw.scaling.maxPerTick === 'number') out.scaling.maxPerTick = raw.scaling.maxPerTick;

    const cd = raw.scaling.cooldown;
    if (cd != null) {
      try { out.scaling.cooldown = typeof cd === 'number' ? cd : ms(cd); } catch { /* invalid — falls to default */ }
    }

    if (raw.scaling.maxPerRole && typeof raw.scaling.maxPerRole === 'object') {
      const mpr = {};
      for (const role of ['action', 'reviewer', 'risk', 'planner']) {
        if (typeof raw.scaling.maxPerRole[role] === 'number') {
          mpr[role] = raw.scaling.maxPerRole[role];
        }
      }
      if (Object.keys(mpr).length) out.scaling.maxPerRole = mpr;
    }

    if (!Object.keys(out.scaling).length) delete out.scaling;
  }

  if (raw.tmux && typeof raw.tmux === 'object') {
    out.tmux = {};
    if (typeof raw.tmux.session === 'string') out.tmux.session = raw.tmux.session;
    if (typeof raw.tmux.capture === 'number') out.tmux.capture = raw.tmux.capture;
  }

  if (raw.backends && typeof raw.backends === 'object') {
    out.backends = {};
    for (const [name, backend] of Object.entries(raw.backends)) {
      if (!backend || typeof backend !== 'object') continue;

      const entry = {};

      // Validate models: three-level nested object (tier → provider → string)
      if (backend.models && typeof backend.models === 'object') {
        const models = {};
        for (const [tier, providers] of Object.entries(backend.models)) {
          if (!providers || typeof providers !== 'object') continue;

          const validated = {};
          for (const [provider, modelId] of Object.entries(providers)) {
            if (typeof modelId === 'string') validated[provider] = modelId;
          }

          if (Object.keys(validated).length) models[tier] = validated;
        }

        if (Object.keys(models).length) entry.models = models;
      }

      // Validate env: flat string-to-string map (optional, user-configured only)
      if (backend.env && typeof backend.env === 'object') {
        const env = {};
        for (const [key, val] of Object.entries(backend.env)) {
          if (typeof val === 'string') env[key] = val;
        }

        if (Object.keys(env).length) entry.env = env;
      }

      if (Object.keys(entry).length) out.backends[name] = entry;
    }

    // Strip empty backends to avoid overriding defaults with nothing
    if (!Object.keys(out.backends).length) delete out.backends;
  }

  if (raw.classify && typeof raw.classify === 'object') {
    out.classify = {};
    if (typeof raw.classify.model === 'string') out.classify.model = raw.classify.model;
    if (typeof raw.classify.maxLines === 'number' && raw.classify.maxLines > 0) out.classify.maxLines = raw.classify.maxLines;
    if (typeof raw.classify.maxRetries === 'number' && raw.classify.maxRetries > 0) out.classify.maxRetries = raw.classify.maxRetries;
    const t = raw.classify.timeout;
    if (t != null) {
      try { out.classify.timeout = typeof t === 'number' ? t : ms(t); } catch { /* invalid — falls to default */ }
    }
    if (!Object.keys(out.classify).length) delete out.classify;
  }

  if (raw.trace && typeof raw.trace === 'object') {
    out.trace = {};
    if (typeof raw.trace.enabled === 'boolean') out.trace.enabled = raw.trace.enabled;
    if (typeof raw.trace.includeOutput === 'boolean') out.trace.includeOutput = raw.trace.includeOutput;
    if (typeof raw.trace.maxOutputChars === 'number') out.trace.maxOutputChars = raw.trace.maxOutputChars;

    if (raw.trace.workflows && typeof raw.trace.workflows === 'object') {
      const workflows = {};
      for (const role of ['planner', 'reviewer', 'risk']) {
        const wf = raw.trace.workflows[role];
        if (wf && typeof wf === 'object') {
          const entry = {};
          if (typeof wf.enabled === 'boolean') entry.enabled = wf.enabled;
          if (typeof wf.maxOutputChars === 'number') entry.maxOutputChars = wf.maxOutputChars;
          if (Object.keys(entry).length) workflows[role] = entry;
        }
      }
      if (Object.keys(workflows).length) out.trace.workflows = workflows;
    }
  }

  if (raw.agents && typeof raw.agents === 'object') {
    const agents = {};
    if (Array.isArray(raw.agents.disallowedTools)) {
      agents.disallowedTools = raw.agents.disallowedTools.filter(
        function isString(t) { return typeof t === 'string'; }
      );
    }
    if (Object.keys(agents).length) out.agents = agents;
  }

  if (raw.proofOfLife && typeof raw.proofOfLife === 'object') {
    out.proofOfLife = {};
    const t = raw.proofOfLife.timeout;
    if (t != null) {
      try { out.proofOfLife.timeout = typeof t === 'number' ? t : ms(t); } catch { /* invalid — falls to default */ }
    }
  }

  if (raw.feedback && typeof raw.feedback === 'object') {
    out.feedback = {};
    if (typeof raw.feedback.enabled === 'boolean') out.feedback.enabled = raw.feedback.enabled;
    if (typeof raw.feedback.threshold === 'number' && raw.feedback.threshold > 0) {
      out.feedback.threshold = raw.feedback.threshold;
    }
    if (Array.isArray(raw.feedback.categories)) {
      out.feedback.categories = raw.feedback.categories.filter(
        function isString(c) { return typeof c === 'string'; }
      );
    }
  }

  if (raw.workspace && typeof raw.workspace === 'object') {
    out.workspace = {};
    if (typeof raw.workspace.cleanup === 'boolean') out.workspace.cleanup = raw.workspace.cleanup;
  }

  if (raw.cleanup && typeof raw.cleanup === 'object') {
    out.cleanup = {};
    const ret = raw.cleanup.retention;
    if (ret != null) {
      try { out.cleanup.retention = typeof ret === 'number' ? ret : ms(ret); } catch { /* invalid — falls to default */ }
    }
    if (typeof raw.cleanup.autoprune === 'boolean') out.cleanup.autoprune = raw.cleanup.autoprune;
  }

  if (raw.prompts && typeof raw.prompts === 'object') {
    const prompts = {};
    for (const role of ['action', 'reviewer', 'planner', 'risk']) {
      if (typeof raw.prompts[role] === 'string') prompts[role] = raw.prompts[role];
    }
    if (Object.keys(prompts).length) out.prompts = prompts;
  }

  if (raw.github && typeof raw.github === 'object') {
    out.github = {};
    if (typeof raw.github.token === 'string' && raw.github.token.length > 0) out.github.token = raw.github.token;
  }

  return out;
}
