# Contributing

Thanks for contributing to Loreli.

## Requirements

- macOS or Linux (Windows is not supported)
- Node.js >= 24
- tmux
- At least one agent backend CLI (Claude, Codex, or Cursor)

## Setup

The example below installs dependencies and creates a local environment file. This matters because many tests rely on GitHub API access, and you should expect `pnpm install` to complete without errors and `.env` to exist after these steps.

```bash
cp .env.example .env
pnpm install
```

Edit `.env` and set `GITHUB_TOKEN`. If you plan to run integration or E2E tests, also set `LORELI_TEST_REPO`.

## Tests

The example below runs the full test suite. This matters because Loreli includes integration tests that talk to GitHub and may spawn LLM CLIs, and you should expect tests to skip if required credentials or backends are missing.

```bash
pnpm test
```

All testing is expected to meet a minimum of 90% coverage for lines, branches, and functions. The test command enforces these thresholds.

When you need a CI-safe run, set `LORELI_TEST_MODE=unit` and run `pnpm test:ci`. This matters because it standardizes skipping backend-dependent agentic tests that require installed LLM CLIs, and you should expect only those suites to report a skip reason.

### Optional E2E

The example below runs end-to-end tests against a dedicated GitHub repo. This matters because it exercises the full orchestration flow and will create and delete real issues, PRs, and discussions; you should only run it when you are prepared for those side effects.

```bash
pnpm e2e
```

## Development Notes

- Follow the coding conventions in `AGENTS.md`.
- Keep documentation current. If you change behavior or APIs, update the relevant README in `packages/<name>/README.md` and the root `README.md`.
- For user-facing changes, add a `.changeset/*.md` entry that matches the semver impact.
- Do not add backward-compatibility shims; update all call sites in the same change.

## Pull Requests

- Use Conventional Commit semantics in commit messages (`feat:`, `fix:`, `docs:`).
- Include clear verification steps (commands run, configs inspected).
- Call out any config contract changes and include the standards compliance summary in the PR description.

## Code of Conduct

Participation is governed by `CODE_OF_CONDUCT.md`.

## Security

If you discover a security issue, follow the instructions in `SECURITY.md`.
