---
id: 261201-170000
title: rolling-bisect resumes on a schedule, because a bisect run's completion wakes nothing
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-rolling-bisect.find, wf.ci-rolling-bisect.next]
prs: []
hypothesis:
  metric: tracked.bisect-stalled-probes
  baseline: 6
  baseline_source: 'Dec 1 2026: six bisect runs of test.yml and browser-test.yml finished and none was followed by a rolling-bisect decision. Two had failed (05:58Z and 13:33Z); one bisect went on only after a manual workflow_dispatch with the origin run id, and then named the culprit correctly. rolling-bisect.yml dispatches bisect runs with the workflow token, and GitHub starts no workflow run for an event that token caused (dispatch excepted), so the workflow_run trigger never fired for them.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

rolling-bisect.yml gets a `schedule` trigger every 15 minutes (`4,19,34,49 * * * *`). A new `find` job picks the
run the decision follows for every trigger: the failed push run (workflow_run), a manual `run_id` (now only from the
default branch), or the schedule's `rolling-bisect.sh sweep`. The sweep finds bisect runs of browser-test.yml and
test.yml by the workflow's path and this repository's id, as a workflow_dispatch on main, and only then reads the
title for the run they bisect. It takes a bisect's newest bisect run when it finished in the last three hours with
none in flight and no decision recorded, checks that its head is on main, and reads the bisected run again: it must
be a failed push run on main of the same workflow. One bisect is resumed per tick; when several wait, they take turns.
With nothing to resume the job reads the two listings and stays green.

Every path now takes the same per-workflow concurrency group, and `next` records each decision except `wait` as an
artifact named `rolling-bisect-decided-<run>-<attempt>`, keyed by the newest finished bisect run (or the failed run
before any). The record is uploaded inside the group, before report and revert start, and `decide` reads it before
anything else: a second run that finds it answers `decided` and does nothing. A re-run that fails is not recorded, so
the next tick tries again. auto-revert.sh's "not reverting twice" check stays as a second guard. No new secret or
token scope: `find` reads only, `next` keeps its scopes, and the upload uses the runner's own token.

Pinned in `scripts/test-rolling-bisect-sweep.sh` (the sweep, the find step, the workflow's shape) and
`scripts/test-rolling-bisect.sh` (the key, the record, and the two-ticks row). Revert the schedule if a bisect is
ever decided twice, or if the sweep's run costs more than its two reads on a quiet tick.
