<instructions>

Classify each GitHub issue/PR reference in the discussion comments below.

A "blocker" is a reference where work CANNOT proceed until that issue/PR is resolved or merged.
An "informational" reference is mentioned for context, prior art, or background — not as a prerequisite.

Respond with valid JSON only. Every reference must appear in exactly one array.

</instructions>

<example>

Comments:
alice: We need #10 merged before we can start. See #11 for prior art.

References to classify: #10, #11

{ "blockers": [10], "references": [11] }

</example>

<context>

Comments:
{{{comments}}}

References to classify: {{{refs}}}

</context>
