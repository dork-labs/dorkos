---
id: 261228-113949
title: Wide pull requests run the unit tests in ten shards
kind: experiment
status: proposed
actor: agent
gates: [wf.test.test-shard]
prs: []
hypothesis:
  metric: gate.wf.test.test-shard.duration_p90@pull_request
  baseline: 37.1
  baseline_source: 'origin/ci-steward-data@ad4a8f3d8d, snapshots/2026-12-25.json..2026-12-27.json: 1,174 pull_request test-shard durations, p50 26.6, p90 37.1, max 41.9 minutes.'
  target: 26
  after_days: 7
ratchet-release: []
field-changes: []
---

DOR-5098. A pull request that reaches `apps/server`, `packages/shared` or a file turbo treats as
global ran on six shards, and those shards are close to the job's 45-minute limit. From
`ci-steward-data`, `pull_request` shards that ran longer than 5 minutes:

| Day   | Shards | p50 (min) | p90 (min) | Max (min) | Over 40 min |
| ----- | ------ | --------- | --------- | --------- | ----------- |
| 11-28 | 683    | 20.5      | 26.2      | 29.4      | 0           |
| 12-12 | 609    | 24.4      | 31.2      | 34.5      | 0           |
| 12-22 | 686    | 23.9      | 31.9      | 35.0      | 0           |
| 12-24 | 755    | 26.6      | 33.9      | 38.3      | 0           |
| 12-26 | 415    | 27.1      | 36.3      | 40.1      | 1           |
| 12-27 | 345    | 30.3      | 39.6      | 41.9      | 27          |

On Dec 28 up to 11:00Z, 27 of 211 six-way shards in the latest 60 `test.yml` runs ran over 40
minutes, and the longest took 43.7. A few more days of this and healthy pull requests get cancelled.

**The change:** those pull requests get ten shards, as every-suite queue builds do (261123-194400).
So do the pull request path's fail-open cases and a pull request into a release branch. Narrow pull
requests keep two shards, and text-only ones keep one. The queue is unchanged.

**Why six is no longer needed:** 261123-194400 kept pull requests at six because the local arming's
CI proof looked for `test-shard (k/6)`. That arming is retired, and `pr-gates` drops the proof reason
(`no-proof`), so the shard count no longer decides anything there.

**Cost:** four more jobs per wide push, about three minutes of setup each. Shards waited 41 s (p50)
and 46 s (p90) for a runner on Dec 27, so there is room today.

**Not explained:** why the shards got slower. Queue shards rose too (p50 15.3 to 23.6 over the same
days) and so did main's (14.2 to 20.7). More shards buy time; finding the cause is the next step.
The queue's own six-shard case (a plan that reaches `apps/server`) had a longest shard of 37.4
minutes on Dec 27, so it is the next one to watch.

**Revert to six** if the p90 wait for a runner on `pull_request` or `merge_group` shards passes 3
minutes on two days running, or if the p90 does not fall below 31. Don't raise the 45-minute limit
to make room.
