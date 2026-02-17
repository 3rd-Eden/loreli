# PDR-009: Non-Blocking Merge

| Field | Value |
|-------|-------|
| **Priority** | P3 |
| **Status** | Draft |
| **Effort** | S |
| **Source** | [Harness Engineering](https://openai.com/index/harness-engineering/) — "Throughput changes the merge philosophy" |

## Problem Statement

The Harness Engineering article describes a shift in merge philosophy driven by agent throughput: "The repository operates with minimal blocking merge gates. Pull requests are short-lived. Test flakes are often addressed with follow-up runs rather than blocking progress indefinitely. In a system where agent throughput far exceeds human attention, corrections are cheap, and waiting is expensive."

The article acknowledges this tradeoff explicitly: "This would be irresponsible in a low-throughput environment. Here, it's often the right tradeoff."

Loreli today has a review cycle that can block indefinitely. The `maxRounds` configuration (default 3, in `packages/config/src/defaults.js` via `watch.maxRounds`) caps revision cycles, after which the system either escalates to HITL or uses a tiebreaker/safety-net auto-approve (`packages/review/src/index.js`, `_escalate()`). But there is no concept of CI tolerance — if external CI checks fail, Loreli has no strategy for retrying or proceeding. There is no test flake awareness. And there is no mechanism to create follow-up issues for post-merge fixes, which would enable the "merge fast, fix forward" philosophy the article describes.

## Current State

### Merge flow (`packages/review/src/index.js`, `land()`)

1. Detect `APPROVED` review on tracked PR
2. Verify cross-provider approval
3. Post signoff comment
4. If `merge.hitl === true`: hand off to human reviewers, kill agents
5. If `merge.hitl === false`: call `hub.merge(repo, prNum, { method })`
6. On merge failure (405, 409): mark completed, log warning

Merge failure handling is terminal — the PR is abandoned. No retry, no follow-up.

### Review escalation (`packages/review/src/index.js`, `_escalate()`)

When `maxRounds` is exceeded:
- If human reviewers configured: trigger HITL
- Otherwise: auto-approve with a "maxRounds exceeded" comment

This handles review stalemates but not CI failures.

### Config (`packages/config/src/defaults.js`)

```js
merge: {
  method: 'squash',
  hitl: false,
  base: 'main'
},
watch: {
  maxRounds: 3
}
```

No CI tolerance, no retry config, no follow-up creation.

## Requirements

1. **R1: CI status awareness** — Before merging, `land()` must check PR CI status (commit checks / status API). When CI is failing, Loreli must not blindly merge.

2. **R2: Configurable CI tolerance** — `loreli.yml` must support a CI tolerance policy: `strict` (all checks must pass), `tolerant` (known-flaky checks can fail), or `skip` (merge regardless of CI). Default should be `strict`.

3. **R3: Test flake retry** — When CI fails with a known flaky pattern, Loreli should retry (re-push or request re-run) up to a configurable number of times before giving up. Flaky patterns are configured per-repo.

4. **R4: Follow-up issue creation** — When CI tolerance permits merging with known issues, Loreli must create a follow-up issue tracking the unresolved problem. The follow-up issue is labeled `loreli:follow-up` and references the merged PR.

5. **R5: Merge retry on transient failures** — When `hub.merge()` fails with transient errors (network, 502, race conditions), Loreli should retry with exponential backoff before giving up.

6. **R6: Post-merge validation** — After merging, Loreli should optionally verify that the main branch CI passes. If main breaks, it should immediately create a revert PR or follow-up fix issue.

## Design Constraints

- **GitHub is the single source of truth**: CI status comes from GitHub's commit status and check runs APIs. Flaky test patterns are configured in `loreli.yml`.
- **Configurable HITL**: The existing Human In The Loop (HITL) remains the ultimate safety net. Non-blocking merge is an opt-in policy for teams with high confidence in their test suites and agent quality.
- **Cross-provider adversarial review**: The review quality bar remains unchanged. Non-blocking merge applies only to CI gates, not to the review approval requirement.

## Proposed Solution

### CI status check in `land()`

Before calling `hub.merge()`, check PR commit status:

```js
const status = await this.hub.status(repo, prNum);
const ciPolicy = this.orchestrator.cfg?.get?.('merge.ci') ?? 'strict';

if (ciPolicy === 'strict' && status.state !== 'success') {
  log.warn(`land: CI not passing for PR #${prNum} (${status.state}) — skipping merge`);
  continue;
}

if (ciPolicy === 'tolerant') {
  const failures = status.checks.filter(c => c.state === 'failure');
  const flaky = this.orchestrator.cfg?.get?.('merge.flaky_checks') ?? [];
  const blocking = failures.filter(c => !flaky.includes(c.name));

  if (blocking.length) {
    log.warn(`land: blocking CI failures for PR #${prNum}: ${blocking.map(c => c.name).join(', ')}`);
    continue;
  }

  // Non-blocking failures — merge but create follow-up
  if (failures.length) {
    await this.createFollowUp(repo, prNum, failures);
  }
}
```

### Follow-up issue creation

```js
async createFollowUp(repo, prNum, failures) {
  const names = failures.map(c => c.name).join(', ');
  const issue = await this.hub.open(repo, {
    title: `Follow-up: CI failures from PR #${prNum}`,
    body: [
      `PR #${prNum} was merged with the following CI failures:`,
      '',
      ...failures.map(c => `- **${c.name}**: ${c.description ?? 'failed'}`),
      '',
      'These should be investigated and resolved.',
      '',
      `Ref: #${prNum}`
    ].join('\n'),
    labels: ['loreli', 'loreli:follow-up']
  });
  log.info(`land: created follow-up issue #${issue.number} for PR #${prNum}`);
}
```

### Config extension (`loreli.yml`)

```yaml
merge:
  method: squash
  hitl: false
  base: main
  ci: strict                     # "strict" | "tolerant" | "skip"
  ci_retry: 2                    # Number of CI re-run attempts for flaky tests
  flaky_checks:                  # Check names that are known-flaky
    - "e2e-integration"
    - "visual-regression"
  merge_retry: 3                 # Retry transient merge failures
  merge_retry_delay: 5000        # ms between retries
```

### Merge retry with backoff

```js
let merged = false;
const retries = this.orchestrator.cfg?.get?.('merge.merge_retry') ?? 1;
const delay = this.orchestrator.cfg?.get?.('merge.merge_retry_delay') ?? 5000;

for (let attempt = 0; attempt < retries; attempt++) {
  try {
    await this.hub.merge(repo, prNum, { method });
    merged = true;
    break;
  } catch (err) {
    if (attempt < retries - 1 && isTransient(err)) {
      await new Promise(r => setTimeout(r, delay * (attempt + 1)));
    } else {
      throw err;
    }
  }
}
```

## Alternatives Considered

1. **Always block on CI** — Require all CI checks to pass before merge. Rejected: this is the current behavior and the article identifies it as counterproductive at high throughput. The strict mode remains the default for safety, but tolerant mode enables teams to opt in to faster merge cycles.

2. **Auto-revert on main break** — Automatically revert the merged PR if main CI fails. Rejected: auto-revert is aggressive and can cause cascading issues in multi-PR scenarios. A follow-up issue is safer and gives humans control over the resolution approach.

3. **Skip CI entirely** — Merge without checking CI at all. Rejected: reckless for most teams. The `skip` mode is available but not recommended — it exists for environments with no CI or with external validation.

4. **Loreli-managed CI** — Have Loreli run tests directly instead of relying on GitHub CI. Rejected: duplicates CI infrastructure and doesn't benefit from GitHub's built-in check integration. Loreli should consume CI results, not produce them.

## Dependencies

- **Enhances**: PDR-004 (gardening PRs are ideal candidates for tolerant merge)
- **Independent of**: Most other PDRs

## Effort Estimate

**S** — Requires CI status check in `land()`, follow-up issue creation, merge retry logic, and config schema extension. All changes are localized to the review workflow and config. Estimated 2-3 days.

## Open Questions

1. **CI check API**: GitHub has both commit statuses and check runs. Should Loreli check both, or prefer one? Check runs are more modern and provide richer data.

2. **Flaky test detection**: Should Loreli automatically detect flaky tests (by tracking check pass/fail history) or require manual configuration? Automatic detection is more valuable but significantly more complex.

3. **Follow-up assignment**: Who should follow-up issues be assigned to? The original action agent? A gardener? Unassigned for human triage?

4. **Main branch protection**: If the target repo has branch protection rules requiring CI to pass, Loreli's tolerant merge will fail at the GitHub API level. Should Loreli detect this and fall back gracefully?
