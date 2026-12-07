---
id: 261206-030000
title: Sub-hourly schedules start about every nine hours, so cron-driven repair work runs late
kind: experiment
status: proposed
actor: agent
gates: [wf.queue-reentry.sweep, wf.review-redispatch.redispatch]
prs: []
hypothesis:
  metric: tracked.cron-start-gap
  baseline: 531
  baseline_source: 'gh run list -e schedule, Nov 29 to Dec 6 2026, consecutive schedule starts: queue-reentry */10 16 starts (median gap 531 min, max 1464), review-redispatch */10 15 (534, 1584), release-window-refresh 7-59/15 16 (539, 1494), rolling-bisect every 15 min 8 (531, 1589), red-budget twice an hour 9 (553, 1535), release-watch hourly 15 (541, 1603), main-red-alarm twice an hour 9 (536, 1583). Expected for */10 is about 1,008 starts in 7 days; seen 15-16. Daily crons ran 6 times in about 6.5 days with a median gap of about 1,750 min (vs 1,440), drifting later each day. Same symptom as ledger 261201-184455 (Dec 1).'
  target: 15
  after_days: 14
ratchet-release: []
field-changes: []
---

## Finding (no change yet)

GitHub starts this repository's sub-hourly `schedule` workflows roughly every nine hours,
not every 10-30 minutes. Work that leans on those crons as a backstop therefore runs hours
late: queue re-entry after an ejection, review re-dispatch, the release-window refresh,
rolling bisect, the red budget and the in-repo red-main alarm. Daily crons still run, but
start later each day.

GitHub documents that scheduled runs can be delayed or dropped under load, and the top of
the hour is busiest; these crons already sit off minute 0, so moving minutes is not the fix.

## What to try (proposed)

Where a job must react within minutes, trigger it on an event instead of a cron:
`workflow_run` of the workflow whose result it acts on, `pull_request` events, or a
`repository_dispatch` sent by the job that knows work is waiting. Keep the cron only as a
slow backstop. One workflow at a time, each with its own entry under this one, measured
by the same metric: the target is a median of 15 minutes or less between the
event and the action for the converted job, and no worse for the rest.

The pull_request twin of required-workflows-on-label (ledger 261206-020000) already took
this route instead of a sweep, for this reason.
