---
id: 261130-231311
title: The red-main alarm runs in GitHub Actions and keeps one issue per red stretch
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-main-red-alarm.poll]
prs: []
hypothesis:
  metric: tracked.unalarmed-red-stretches
  baseline: 1
  baseline_source: "Nov 26-29 2026: browser-test push runs on main were red from Nov 26 10:31Z until Nov 29 (66 of 68 runs on Nov 27-28) while 94 PRs merged, and nobody was told for about 3 days. The laptop alarm (ci-steward bin/main-red-alarm.sh) never ran: its DorkOS schedule needs a person's approval."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Step 2 of the thin-gates plan (DOR-5579). Main's net has to page someone before the queue can drop to
typecheck and build. The alarm now runs in GitHub Actions, from main's copy:
`.github/workflows/main-red-alarm.yml` on every completed push run on main of the eight workflows
behind main's required checks (browser-test, test, lint, credential-free-build, db-check,
docs-openapi-check, scripts-test, Codex binary (macOS)), and every 30 minutes for escalation.
`scripts/main-red-alarm.sh` keeps one issue per workflow per red stretch, labelled `main-red`:
RED opens it at once with no assignee (most red runs are flakes cleared in minutes, and
after-merge-alert has told the author); STILL-RED comments at 60 minutes, assigning doriancollier, and
then at most every 2 hours; RESTORED comments with the minutes red and closes it once the newest completed push run
is green. State lives in an HTML-comment marker in the issue body, so there is no other store. A
cancelled or skipped run is never red; a run counts by its latest attempt.

The closed issues are the record the red-budget check (a later step) reads, so the open time is the
alarm's first poll and the marker's `since` is the stretch's first red run.

Pinned in `scripts/test-main-red-alarm.sh`: `decide` case by case, including the Nov 26 shape
(a rolling run cancelled between red runs), and `act`'s exact GitHub writes through a stub `gh`.

Evaluate Dec 14: every red stretch over 30 minutes in the window has a main-red issue within one
poll. Revert (or narrow the list) if flakes on a re-run workflow open and close issues often enough to
bury the real ones.
