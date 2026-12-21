---
id: 261221-151944
title: The daily cut wakes on several independent scheduled workflows, and dispatches are confirmed by run id
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.due
  - wf.daily-release.advance
prs: []
hypothesis:
  metric: tracked.timed-slot-misses
  baseline: 1
  baseline_source: "Dec 20-21 2026: GitHub dropped most scheduled ticks repo-wide. daily-release's own crons ('7 12 * * *' and the :17/:37/:57 net) fired 7 times in 26 h; the last run on Dec 21 was 07:59Z, so the 12:07Z cut never started, and with no merge to main since 01:43Z CLI Smoke Test woke nothing. Other scheduled workflows did run after 12:07Z (ci-cache-cleanup 12:21Z, ci-steward 12:48Z). Separately, run 50705777558 dispatched desktop-release.yml (run 50705851924, created 01:12:00Z, 'Desktop Release v0.158.0') but the run list never showed it in 90 s, so the step failed."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

With several independent scheduled wakes, the day's cut starts within an hour of
12:07Z on days with no merges.

- `workflow_run` now also lists red-budget, release-watch, review-redispatch and
  ci-steward. Each runs on a schedule and none runs once per pull request.
  Left out on purpose: main-red-alarm, rolling-bisect, queue-reentry and
  release-window-refresh also wake after every PR's checks (a `plan` run each),
  and ci-cache-cleanup runs for every closed PR, an untrusted wake that would
  replace a waiting trusted one in the concurrency group. The trust rules are
  unchanged: `due` still accepts only a finished run started by a schedule,
  dispatch, workflow_run or push, from this repository, on main or vX.Y.Z.
  GitHub documents no limit on the length of `workflow_run.workflows`; the
  three-level chain limit holds (release-watch and review-redispatch after CLI
  Smoke Test are level 2, this file level 3).
- The dispatch step reads the run URL `gh workflow run` prints, takes its id
  with a whole-line match for this repository, and polls
  `repos/<repo>/actions/runs/<id>` (`.path` must be the dispatched workflow's
  file) for up to 90 s, with the workflow token. A run of another workflow fails
  at once. With no URL printed (an older gh), the old run-list poll stays.

Measure: on the next 5 releases, minutes from 12:07Z to the start of the run that
cut (target under 60 on every day with no merge to main), and dispatch-step
failures with the run created (target 0).

Revert if the extra wakes push Actions minutes or the workflow token's API budget
past their limits, or if any wake acts for a pull request's run.
