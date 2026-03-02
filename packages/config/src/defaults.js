import ms from 'ms';

/**
 * Built-in defaults for every configurable value in Loreli.
 * This is the lowest-priority layer in the resolution chain.
 *
 * Duration values use human-readable strings converted via `ms()`
 * at module load time. All exported values are milliseconds.
 *
 * @type {object}
 */
export default {
  repo: undefined,
  theme: 'transformers',
  reviewers: [],
  model: 'balanced',
  merge: {
    method: 'squash',
    hitl: false,
    base: 'main'
  },
  pr: {
    validation: {
      command: 'npm test'
    },
    selfReview: {
      enabled: true
    }
  },
  hitl: {
    timeout: ms('3d')
  },
  timeouts: {
    stall: ms('10m'),
    shutdown: ms('1m'),
    poll: ms('2s'),
    rapidDeath: ms('15s'),
    proxyDiscovery: ms('5s'),
    nudge: true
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
    interval: ms('1m'),
    maxRounds: 7,
    maxClaims: 3
  },
  scaling: {
    maxAgents: 8,
    maxPerTick: 2,
    cooldown: ms('30s')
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
  classify: {
    model: 'fast',
    maxLines: 100,
    timeout: ms('30s'),
    maxRetries: 5
  },
  trace: {
    enabled: true,
    includeOutput: true,
    maxOutputChars: 8000
  },
  agents: {
    disallowedTools: ['gh', 'curl']
  },
  proofOfLife: {
    timeout: ms('5m')
  },
  workspace: {
    cleanup: false
  },
  cleanup: {
    retention: ms('12h'),
    autoprune: true
  },
  workflows: {
    action: {
      model: 'balanced',
      maxAgents: 3
    },
    reviewer: {
      model: 'balanced',
      maxAgents: 2,
      trace: { enabled: true, maxOutputChars: 4000 }
    },
    risk: {
      model: 'fast',
      maxAgents: 3,
      skip: false,
      trace: { enabled: true, maxOutputChars: 2000 }
    },
    planner: {
      model: 'powerful',
      maxAgents: 1,
      trace: { enabled: true, maxOutputChars: 4000 }
    }
  },
  feedback: {
    enabled: true,
    threshold: 5,
    categories: ['naming', 'architecture', 'testing', 'documentation', 'performance', 'security'],
    hitl: false
  },
  github: {
    token: undefined
  }
};
