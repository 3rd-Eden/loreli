Analyze this discussion text and classify each referenced issue/PR number as either a blocking dependency or an informational reference.

Referenced issues: {{refs}}

A reference is a **blocker** if the text indicates it must be resolved, merged, or closed before this work can proceed (e.g., "blocked by", "depends on", "needs #N merged first", "waiting for #N").

A reference is **informational** if it is mentioned for context, background, or related reading (e.g., "see #N for context", "related to #N", "similar to #N").

Respond with ONLY a JSON object. Do not wrap in markdown. Do not add any other text.
{"blockers": [<number>, ...], "references": [<number>, ...]}

{{{content}}}
