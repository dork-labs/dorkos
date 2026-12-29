---
id: 261229-130000
title: A cut starts a waiter that wakes the release when its release PR merges, so QA starts by itself
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-wake.wake
  - wf.daily-release.cut-wake
prs: []
hypothesis:
  metric: tracked.release-pr-merge-to-qa-minutes
  baseline: 1440
  baseline_source: "v0.167.0 (Dec 29 2026), read from the release PR and `gh run list -w daily-release.yml`: release PR #6497 merged at 12:39:11Z and QA was started only by a person's action=advance at 12:40:01Z. A person's dispatch counts as 1440 by the metric's definition."
  target: 10
  after_days: 14
ratchet-release: []
field-changes: []
---

QA starts within minutes of the release PR merging, with no person, on a morning when nothing else
merges.

Why it stalled: the release PR merges into `release/vX.Y.Z`. No workflow in `daily-release`'s wake
list runs on that push, and GitHub drops many of the 20-minute net's ticks. Until now a later merge
to main started QA by luck.

- `daily-release.yml`: a new job, `cut-wake`, runs after a cut that succeeded (a daily cut, a
  resumed one or a rollback) and dispatches `release-wake.yml` with `wait_pr`. It is a job of its
  own so that `cut`, which holds the merge-tail App key, gains no permission. Three failed
  dispatches end it red; the cut is never repeated for it.
- `release-wake.yml`: with `wait_pr` it waits, up to 180 minutes, for this repository's
  `release-commit/vX.Y.Z` PR to merge into `release/vX.Y.Z`, then goes on as before: it waits
  behind a pending `daily-release` run and dispatches `action=advance`, which never starts a cut.
  Out of time, it wakes the release anyway and ends red. One new permission, pull requests read.
- No step starts twice: the wake dispatches no step, and `daily-release` runs one at a time and
  reads the state fresh.
- Fixtures: `scripts/test-release-wake.sh`, `scripts/test-daily-release.sh`.

The cost is one idle runner for the minutes the release PR takes to merge, once a release.

Measure: on the next 5 releases, the metric above, and one `release-wake` run named
"release PR" per release.

Revert if a wake replaces a pending `daily-release` run, or if a release gets two `release-qa` runs
for the same tip.
