import hex from 'text-hex';

/**
 * Build label definition objects (with deterministic colors) for hub.ensure().
 * Colors are generated from the label name using text-hex — no hardcoded palette.
 * Each unique label name always produces the same hex color.
 *
 * @param {string[]} names - Label names from identity.labels().
 * @returns {Array<{name: string, color: string, description: string}>}
 */
export function definitions(names) {
  return names.map(function define(name) {
    const color = hex(name).replace('#', '');
    const value = name.includes(':') ? name.split(':')[1] : name;
    let description = '';

    if (name === 'loreli') description = 'Managed by Loreli agent orchestration';
    else if (name.startsWith('provider:')) description = `AI provider: ${value}`;
    else if (name.startsWith('model:')) description = `AI model: ${value}`;
    else if (name.startsWith('role:')) description = `Agent role: ${value}`;

    return { name, color, description };
  });
}
