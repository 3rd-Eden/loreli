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
  watch: {
    interval: 60000,
    maxRounds: 3
  },
  workspace: {
    root: '/tmp',
    cleanup: true
  },
  tmux: {
    session: 'loreli',
    capture: 500
  },
  backends: {
    claude: {
      env: {
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1'
      },
      models: {
        fast: { anthropic: 'claude-haiku-4-5-20251001' },
        balanced: { anthropic: 'claude-sonnet-4-5-20250929' },
        powerful: { anthropic: 'claude-opus-4-5-20251101' }
      }
    },
    codex: {
      models: {
        fast: { openai: 'gpt-5-mini' },
        balanced: { openai: 'gpt-5.1-codex' },
        powerful: { openai: 'gpt-5.2-pro' }
      }
    },
    cursor: {
      models: {
        fast: { anthropic: 'sonnet-4.5', openai: 'gpt-5.3-codex-low' },
        balanced: { anthropic: 'sonnet-4.5-thinking', openai: 'gpt-5.3-codex' },
        powerful: { anthropic: 'opus-4.6-thinking', openai: 'gpt-5.1-codex-max' }
      }
    }
  },
  agents: {
    disallowedTools: ['gh', 'curl']
  },
  github: {
    token: undefined
  }
};
