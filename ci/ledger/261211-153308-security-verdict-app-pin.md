---
id: 261211-153308
title: The cloud Security verdict can be pinned to a dedicated App, so only that App's status counts
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.pr-gates.pr-gates
  - wf.security-verdict.poster
  - wf.security-verdict.security-verdict
  - wf.release-publish.gate
  - wf.daily-release.plan
prs: []
ratchet-release: []
field-changes: []
---

Hardening from Security's posture note of Dec 11 (F1). `pr-gates` and the release gate count a
`security-verdict` status from `github-actions[bot]`; Security wants only a dedicated App's
verdict to count. `ci/security/signoff.sh` now pins
who may post it: `SECURITY_VERDICT_BOT_USER_ID=0` keeps today's rule; any other value is the bot
user id of the dedicated verdict App, and then only that App's newest status counts.
`security-verdict.yml` reads the same pinned line in a new `poster` job and, for the App, enters the
`security-verdict` environment and mints a token narrowed to `statuses: write`, so the poster and
the readers switch in one merge. The pin lives in main's file, never a variable or the event.

A second pinned line, `SECURITY_VERDICT_APP_SINCE`, keeps GitHub Actions verdicts created before the
switch counting, so PRs reviewed before it, open or already merged (the release gate reads those),
need no new review. `created_at` is GitHub's, so a later status cannot claim an earlier time.

This change pins `0`: nothing changes until Dorian creates the App and a reviewed PR pins its id
(`ci/security-gate-promotion.md`, "The verdict App").

Nothing measurable should move while the pin is `0`: hygiene. Revert this change if the first
`security-verdict` run after it merges posts no status (the job's `environment:` evaluates to an
empty name, which must mean "no environment"). After the pin lands, revert to `0` if a review
run's pass does not reach `pr-gates` (the status is missing or posted by the wrong creator), read
from the first three PRs reviewed after the switch.
