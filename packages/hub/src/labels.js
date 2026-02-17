import hex from 'text-hex';

/**
 * Known loreli: label descriptions keyed by suffix.
 * Used to generate human-readable descriptions for namespaced labels.
 *
 * @type {Record<string, string>}
 */
const KNOWN = {
  planner: 'Agent role: planner',
  action: 'Agent role: action',
  reviewer: 'Agent role: reviewer',
  approved: 'Approved by reviewer agent',
  'changes-requested': 'Changes requested by reviewer agent',
  'needs-attention': 'Escalated — requires human attention',
  parent: 'Parent tracking issue for a planning objective',
  openai: 'AI provider: openai',
  anthropic: 'AI provider: anthropic'
};

/**
 * Build label definition objects (with deterministic colors) for hub.ensure().
 *
 * Colors are generated from the label name using text-hex — no hardcoded palette.
 * Each unique label name always produces the same hex color.
 *
 * All agent labels use the `loreli:` namespace prefix to avoid collisions
 * with existing repository labels. The base `loreli` label is the only
 * one without the colon prefix.
 *
 * @param {string[]} names - Label names (e.g. ['loreli', 'loreli:planner']).
 * @returns {Array<{name: string, color: string, description: string}>}
 */
export function definitions(names) {
  return names.map(function define(name) {
    const color = hex(name).replace('#', '');
    let description = '';

    if (name === 'loreli') {
      description = 'Managed by Loreli agent orchestration';
    } else if (name.startsWith('loreli:')) {
      const suffix = name.slice('loreli:'.length);
      description = KNOWN[suffix] ?? `Loreli: ${suffix}`;
    }

    return { name, color, description };
  });
}
