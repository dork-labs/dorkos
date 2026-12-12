---
id: 261211-203541
title: The mid-run push guard never blocks a push for a stale run
kind: incident-fix
status: proposed
actor: agent
gates:
  - lefthook.pre-push.ci-midrun
prs: []
hypothesis:
  metric: tracked.job-minutes-per-merged-pr
  baseline: 1366.5
  baseline_source: 'ci-steward-data verdicts/261123-194934.json, after-window 2026-11-23T22:29Z to 2026-12-07T22:29Z (n=550): 1366.5 job-minutes per merged PR.'
  target: 1366.5
  after_days: 14
ratchet-release: []
field-changes: []
---

## What happened

In the "One agent ships it" pilot (Dec 9-10), `ci-midrun` held a lead's push for about an hour
while old CI ran. The guard refuses for at most ten minutes per run, but two things let it cost
more. It counted any queued or running `test`/`browser-test` run listed for the branch, including
runs on a commit the last push had already replaced and runs from events a push never cancels. And
its refusal said "Wait for them to finish", which an agent followed literally: a full PR run is
about an hour.

## What changed

`scripts/pre-push-midrun-check.mjs` now asks `gh` for each run's `event` and `headSha` and counts a
run only when it is a `pull_request` run (the only event with `cancel-in-progress`) on the branch's
last pushed commit: the remote-tracking ref, or the newest listed run's commit when there is none.
The refusal prints the clock time it lifts ("Push again at HH:MM UTC (in N min)") and says not to
wait for the runs to finish. The ten-minute window, `CI_PUSH_ANYWAY=1` and its log are unchanged.

## Hypothesis

This removes refusals that saved nothing, so cancelled job-minutes should not rise: job-minutes
per merged PR stays at or under the 1366.5 baseline over 14 days. The real gain (no push held
past ten minutes) is not in `ci/metrics.yaml`; read it from `ci-midrun/overrides.jsonl` and lead
time-lost logs.

## What would make us revert

Job-minutes per merged PR rising clearly above the baseline with cancelled PR runs named as the
cause, or a refusal missing for a run that the push did cancel (a wrong `headSha` match).
