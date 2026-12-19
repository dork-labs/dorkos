---
id: 261201-184455
title: rolling-bisect's next job waits for the bisect run it started and decides again
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-rolling-bisect.next]
prs: []
hypothesis:
  metric: tracked.bisect-probe-to-next
  baseline: 7
  baseline_source: 'Dec 1 2026: test.yml bisect run 46654690222 (the probe of H for push run 46649088485) finished at 13:33:39Z; the next decision was rolling-bisect run 46658845900 at 13:40:30Z, which a person dispatched by hand (it named the culprit). Nothing automatic followed it: a bisect run dispatched with the workflow token raises no workflow_run, and the schedule sweep added at 15:22Z (#4906, ledger 261201-170000) had started 0 times by 18:30Z while other every-10-minute crons in this repo started about every 8-10 hours. Without the manual dispatch the wait had no bound.'
  target: 2
  after_days: 14
ratchet-release: []
field-changes: []
---

`next` no longer ends after it dispatches a bisect run. `scripts/rolling-bisect-next.sh` runs the same facts and
decide as every wake-up, acts (dispatch or re-run), then finds the run it started by id: after a dispatch, the bisect
run of this origin titled for that sha and newer than any listed before the dispatch (`rolling-bisect.sh probe`,
matched by path, repository, event and branch before the title); after a re-run, that run at its next attempt. It
reads that run once a minute and decides again when it completes, until a verdict, nothing in flight, or 240 reads
(about four hours: a 16-merge browser-test bisect, probes taking 22-27 minutes on Dec 1, with up to 3 re-runs). At the
cap the job exits 0 with one plain log line; `timeout-minutes` is 285.

Idempotency: every path still takes the per-workflow concurrency group, so no wake-up decides while the job waits.
The job writes the record of the newest decision it acted on, and the record step uploads it after the step whatever
its exit (`always()`). Only the newest is needed: a key is the newest finished bisect run, so an older key never
returns, and a run the job started is in flight until it finishes, which decide answers `wait`. A wake-up that finds
`wait` or `decided` with a bisect run of its origin in flight now takes over the wait for it. The workflow_run,
schedule and dispatch triggers stay as backstops.

Cost: while a bisect is open one runner sleeps in `next`, and the group is held, so a newer wake-up for the same
workflow queues (GitHub keeps one pending job per group and cancels the older pending one).

Pinned in `scripts/test-rolling-bisect-wait.sh` (a whole bisect in one job, the cap, a failed, cancelled or passing
probe, the same finished probe handled twice, the late-listed dispatch) and `scripts/test-rolling-bisect.sh` (the
step). Revert if a bisect ever acts twice on one state, or if the wait holds the group past a real red main's first
decision for more than its cap.
