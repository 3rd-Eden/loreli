/**
 * Built-in defaults for every configurable value in Loreli.
 * This is the lowest-priority layer in the resolution chain.
 *
 * @type {object}
 */
export default {
  theme: 'transformers',
  reviewers: [],
  model: 'balanced',
  merge: {
    method: 'squash',
    gate: 'auto',
    base: 'main'
  },
  timeouts: {
    stall: 600000,
    shutdown: 60000,
    poll: 2000
  },
  log: {
    level: 'info',
    maxSize: 10 * 1024 * 1024,
    maxFiles: 3
  },
  labels: {
    track: true,
    extra: []
  },
  tmux: {
    session: 'loreli',
    capture: 500
  }
};
