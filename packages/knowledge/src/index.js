/**
 * Knowledge capture engine — the write path.
 *
 * Classifies review feedback via LLM, detects recurring patterns across PRs,
 * proposes promotions via GitHub Discussions, and applies approved
 * promotions by creating issues.
 *
 * @module loreli/knowledge
 */

import { mark, parse } from 'loreli/marker';
import { classify as llmClassify } from 'loreli/classify';
import { logger } from 'loreli/log';
import { createHash } from 'node:crypto';

const log = logger('knowledge');

/**
 * Classify review feedback text into a category via LLM.
 *
 * Delegates to `loreli/classify` using the `feedback` prompt template.
 * The prompt defines six categories: naming, architecture, testing,
 * documentation, performance, security.
 *
 * @param {string} feedback - Review comment text.
 * @param {object} [opts] - Options.
 * @param {object} opts.backends - BackendRegistry instance. Required.
 * @param {object} [opts.config] - Config instance for model/timeout resolution.
 * @returns {Promise<{category: string, confidence: number}>}
 */
export async function classify(feedback, opts = {}) {
  const result = await llmClassify('feedback', feedback, {
    backends: opts.backends,
    config: opts.config
  });
  return { category: result.category, confidence: result.confidence ?? 0.8 };
}

/**
 * Compute a stable fingerprint for a pattern summary.
 *
 * @param {string} summary - Pattern summary text.
 * @returns {string} Hex digest (first 12 chars).
 */
function fingerprint(summary) {
  return createHash('sha256').update(summary).digest('hex').slice(0, 12);
}

/**
 * Scan review comments for loreli:feedback markers and detect
 * recurring patterns above the configured threshold.
 *
 * @param {object} hub - Hub instance.
 * @param {string} repo - "owner/name" repository.
 * @param {object} [opts] - Options.
 * @param {number} [opts.threshold=5] - Minimum occurrences.
 * @param {string} [opts.category] - Filter to a specific category.
 * @returns {Promise<Array<{summary: string, category: string, count: number, fingerprint: string, providers: Record<string, number>, refs: Array<{ref: string, type: 'pr'|'discussion', excerpt: string, provider: string}>}>>}
 */
export async function patterns(hub, repo, opts = {}) {
  const threshold = opts.threshold ?? 5;
  const buckets = {};

  /**
   * @param {string} key - Category key.
   * @param {{ref: string, type: string, excerpt: string, provider: string}} item
   */
  function push(key, item) {
    if (!buckets[key]) buckets[key] = { items: [], providers: {} };
    buckets[key].items.push(item);
    buckets[key].providers[item.provider] = (buckets[key].providers[item.provider] ?? 0) + 1;
  }

  const results = await hub.searchIssues(repo, 'loreli:feedback');
  for (const item of results) {
    if (item.type !== 'pr') continue;
    try {
      const comments = await hub.comments(repo, item.number);
      for (const c of comments) {
        const data = parse(c.body, 'feedback');
        if (!data?.category) continue;
        if (opts.category && data.category !== opts.category) continue;

        push(data.category, {
          ref: String(item.number),
          type: 'pr',
          excerpt: c.body.slice(0, 120).replace(/<!--[^>]*-->/g, '').trim(),
          provider: data.provider ?? 'unknown'
        });
      }
    } catch { /* non-fatal */ }
  }

  try {
    const cat = await hub.category(repo, 'Loreli');
    const discussions = await hub.discussions(repo, cat.id);
    for (const disc of discussions) {
      try {
        const comments = await hub.discussionComments(disc.id);
        for (const c of comments) {
          const data = parse(c.body, 'feedback');
          if (!data?.category) continue;
          if (opts.category && data.category !== opts.category) continue;

          push(data.category, {
            ref: String(disc.number),
            type: 'discussion',
            excerpt: c.body.slice(0, 120).replace(/<!--[^>]*-->/g, '').trim(),
            provider: data.provider ?? 'unknown'
          });
        }
      } catch { /* non-fatal */ }
    }
  } catch { /* non-fatal — discussions may not be available */ }

  const found = [];
  for (const [category, bucket] of Object.entries(buckets)) {
    if (bucket.items.length < threshold) continue;

    const crossProvider = Object.keys(bucket.providers).length > 1;
    const effective = crossProvider ? threshold - 1 : threshold;
    if (bucket.items.length < effective) continue;

    found.push({
      summary: `${category} feedback pattern (${bucket.items.length} occurrences)`,
      category,
      count: bucket.items.length,
      fingerprint: fingerprint(category),
      providers: bucket.providers,
      refs: bucket.items
    });
  }

  return found;
}

/**
 * Determine the suggested promotion target based on feedback source distribution.
 *
 * @param {Array<{type: string}>} refs - Pattern refs with type discriminator.
 * @returns {'planner'|'action'|'agents'}
 */
function target(refs) {
  const planCount = refs.filter(function isDisc(r) { return r.type === 'discussion'; }).length;
  const prCount = refs.filter(function isPr(r) { return r.type === 'pr'; }).length;
  if (planCount > prCount) return 'planner';
  if (prCount > planCount) return 'action';
  return 'agents';
}

/**
 * Map of target keys to file paths for objective() output.
 *
 * @type {Record<string, string>}
 */
const OBJECTIVE_FILES = {
  agents: 'AGENTS.md',
  planner: '.loreli/planner.md',
  reviewer: '.loreli/review.md',
  action: '.loreli/action.md',
  risk: '.loreli/risk.md'
};

/**
 * Format a detected feedback pattern into a planning objective string.
 *
 * Embeds a `loreli:feedback` marker so downstream tools can auto-detect
 * the feedback category and apply appropriate labels.
 *
 * @param {object} pattern - Pattern from patterns().
 * @returns {string} Planning objective text.
 */
export function objective(pattern) {
  const suggested = target(pattern.refs);
  const file = OBJECTIVE_FILES[suggested] ?? 'AGENTS.md';
  const refs = pattern.refs
    .slice(0, 10)
    .map(function fmt(r) {
      const prefix = r.type === 'discussion' ? 'Discussion' : 'PR';
      return `- ${prefix} #${r.ref}: "${r.excerpt}"`;
    })
    .join('\n');

  return [
    mark('feedback', { category: pattern.category }),
    '',
    `Update \`${file}\` to enforce a new standard for "${pattern.category}"`,
    'based on recurring review feedback.',
    '',
    `This pattern appeared ${pattern.count} times:`,
    refs,
    '',
    `Category: ${pattern.category}`,
    `Suggested target: ${file}`
  ].join('\n');
}

/**
 * Extract unique issue/PR number references from discussion comments.
 * Matches `#N` patterns in comment bodies.
 *
 * @param {Array<{body: string, author?: string}>} comments - Discussion comments.
 * @returns {number[]} Unique referenced numbers.
 */
export function extractRefs(comments) {
  const refs = new Set();
  for (const c of comments) {
    for (const m of c.body.matchAll(/#(\d+)/g)) refs.add(Number(m[1]));
  }
  return [...refs];
}

/**
 * Classify issue/PR references as blockers or informational via LLM.
 *
 * Delegates to `loreli/classify` using the `blocker` prompt template,
 * which returns per-ref classification: `{blockers: [...], references: [...]}`.
 *
 * @param {Array<{body: string, author?: string}>} comments - Discussion comments containing the refs.
 * @param {number[]} refs - Extracted reference numbers.
 * @param {object} [opts] - Options.
 * @param {object} opts.backends - BackendRegistry instance. Required.
 * @param {object} [opts.config] - Config instance.
 * @returns {Promise<{blockers: number[], references: number[]}>}
 */
export async function classifyRefs(comments, refs, opts = {}) {
  if (!refs.length) return { blockers: [], references: [] };

  const text = comments.map(function format(c) {
    return c.author ? `${c.author}: ${c.body}` : c.body;
  }).join('\n');

  const result = await llmClassify('blocker', text, {
    backends: opts.backends,
    config: opts.config,
    vars: { refs: refs.map(function fmt(r) { return '#' + r; }).join(', ') }
  });

  return {
    blockers: result.blockers ?? [],
    references: result.references ?? []
  };
}
