Classify this terminal output from an AI coding agent into exactly one state.
{{#model}}
The agent was launched with model `{{model}}` on the `{{backend}}` backend (role: {{role}}).
{{/model}}

States:
- working: Agent is mid-task, output is progressing normally
- waiting_for_input: Agent at a prompt waiting for user input
- option_dialog: Agent showing a Y/N or selection dialog that needs a keystroke
- error_loop: Agent repeating the same error without making progress
- idle: Agent finished all tasks or has no pending work
- fatal: Agent hit a fatal infrastructure error (rate limit, auth failure, budget exhaustion, invalid model)
- dead: Agent process exited or crashed — output shows exit code, stack trace, or abrupt termination

For option_dialog, include the tmux key names needed to dismiss the dialog in `remedy` (e.g. "Enter", "Down Enter", "Escape"). For all other states, set remedy to null.

Respond with ONLY a JSON object. Do not wrap in markdown. Do not add any other text.
{"category": "<state>", "reasoning": "<one sentence explanation>", "confidence": <0.0 to 1.0>, "remedy": "<tmux keys or null>"}

{{{content}}}
