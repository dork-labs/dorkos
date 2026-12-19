---
id: 261207-223715
title: The red-main alarm watches the nightly Evals run, by its schedule runs on main
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-main-red-alarm.poll, wf.ci-red-budget.measure]
prs: []
hypothesis:
  metric: tracked.unalarmed-red-stretches
  baseline: 1
  baseline_source: 'Nov 29 to Dec 7 2026: the scheduled Evals run on main failed every night from Nov 29 (first red at 2eb5212f5c, last green Nov 28 at dc51d9b613) until QA read it on Dec 7. Ten rooms test-mode cases answered 401 on POST /api/rooms (run 47922454477). Evals is not a required check, and main-red-alarm read only the push runs of its eight workflows, so nobody was told for 8 days.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Evals runs on main only by `schedule` (08:00 UTC), never on push, so the alarm in ledger
261130-231311 could not see it: `scripts/main-red-alarm.sh` asked GitHub only for
`event=push` runs.

Each `WORKFLOWS` line may now name a third field, the event its runs on main are read by.
It defaults to `push`, so the eight existing workflows read exactly as before. `Evals` is
added as `Evals|evals.yml|schedule`. In `main-red-alarm.yml` it joins `workflow_run.workflows`,
and the job's `if` also takes a completed `schedule` run on main, so the alarm reacts when
the nightly run ends rather than waiting for the cron (ledger 261206-030000: sub-hourly
crons start about every nine hours). The issue text names the event (`schedule run`) in
place of `push run`.

`scripts/red-budget.sh` leaves `main is red: Evals` out of main's red budget. Evals guards no
merge, and a nightly run's red stretch lasts until the next night, so counting it would breach
the budget (one stretch over 4 hours) on every red night and ask the queue to re-run suites
that have nothing to do with it. Pinned in `scripts/test-red-budget.sh`.

Pinned in `scripts/test-main-red-alarm.sh`: Evals is read with `event=schedule`, a
workflow naming no event is read with `event=push`, only Evals names an event, nine
workflows are polled, and the job's `if` takes push or schedule runs on main only.

Evaluate Dec 21: any red stretch of the nightly Evals run on main has a `main is red: Evals`
issue within one poll of the run ending. Revert (or drop Evals from the list) if its
nightly runs open and close issues often enough to bury the required workflows' ones.
