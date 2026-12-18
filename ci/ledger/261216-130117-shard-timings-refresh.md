---
id: 261216-130117
title: Refresh the shard timings and warn before they expire
kind: experiment
status: proposed
actor: agent
gates: [wf.test.test-shard]
prs: []
hypothesis:
  metric: gate.wf.test.test-shard.duration_p90@pull_request
  slo: pr-feedback
  baseline: 30.4
  baseline_source: 'origin/ci-steward-data snapshots/2026-12-09.json..2026-12-15.json: 2,435 pull_request test-shard durations, linear p90 30.4 min (p50 21.9). Same window, merge_group: p90 21.4 (p50 17.2). All before the snapshot expired at 2026-12-15T23:16Z.'
  target: 24
  after_days: 7
ratchet-release: []
field-changes: []
---

Follows 261104-040000 (duration-aware shards), which said to refresh
`scripts/sharding/durations.json` weekly. Nothing did. The snapshot was measured
2026-11-15 from run 43771272162 (5,093 files). `balance.ts` refuses data over 30
days old, so since 2026-12-15T23:16Z every shard has used Vitest's hash/count
split. Before that it was already stale: the suite has 7,095 files today, so
about 2,000 files were placed at their package's median time.

Measured, 67 pull_request runs 2026-12-09..16 (job wall time, six shards):

- Code runs without the import lane (40): per-job p50 24.2, p90 30.5; slowest
  shard per run p50 30.0, p90 32.6. The hash fallback changed nothing visible
  yet (code runs' slowest-shard p50 29.7 over 32 runs before, 28.7 over 24 runs
  in the first 14 hours after): the old snapshot was already off.
- Main push run 49793473881 (10 shards, hash split): recorded test work per
  shard 8.5 to 16.2 min, job walls 11.3 to 18.3. About 2.5 min a shard is setup.

**Change 1: refresh.** New snapshot from that green main run's ten
`vitest-shard-report-*` artifacts, `node scripts/sharding/refresh.mjs`. 7,095
files, 121.6 serial test-minutes (`apps/server` 90.3, `apps/client` 16.2).
Balancing it with `balance.ts`, largest shard in serial test-minutes:

| Shards | Largest | Spread      |
| ------ | ------- | ----------- |
| 6      | 20.64   | 20.06-20.64 |
| 7      | 17.77   | 17.16-17.77 |
| 8      | 15.67   | 14.97-15.67 |
| 10     | 12.61   | 11.94-12.61 |

The server package is not a floor: the balancer splits it file by file, and its
longest file is 53 s. So no split of `apps/server` into two turbo tasks. Six
shards should land near 20.6 + 2.5 = 23 min for a full sweep, hence the target
of 24 (from 30.4). That is a simulation of test work, not wall time.

**Change 2: no more silent expiry.** `mode.mjs` now prints a `::warning::` on
every shard once the snapshot is over 25 days old, and another once it has
expired, with the refresh command. Chosen over a weekly workflow that refreshes
and opens a PR: a PR opened with `GITHUB_TOKEN` starts no checks, so it would
need a new app token with write access, a new path Security reads. The warning
needs no new access. Next due: about 2027-01-10 (warning) and 2027-01-15
(expiry).

**Not changed: PR shard count.** Eight PR shards would give 15.7 + 2.5 = 18 min,
under 20, for two more jobs per wide PR. One change at a time: if the p90 after
7 days is still over 24, going to eight is its own entry.

**Not changed: the import lane (DOR-5110, ledger 261123-195117).** #5751's
review read its PR p50 rise (18.6 to 20.1) as the lane's cost. Measured, lane
runs are faster: slowest shard p50 13.8 min with the lane (16 runs) vs 30.0
without (40). The rise is the stale snapshot and the mix of PRs. The lane's real
cost is planning: each shard reads the same server import graph, about 100 s
(85-110 s whether it picks 136, 605 or 1,790 server files; runs 49798015518,
49749367555, 49688146546). On a small change that is half the shard. Planning
once in `test-shard-count` would save about 8 runner-minutes a run but put
install, build and the 100 s graph read in front of every shard, so the slowest
shard would finish later. Left as is.

Revert the snapshot (keep the warning) if the p90 rises, or if union-check or
quarantine-gate refusals rise over the window. Never raise the 45-minute
timeout to make the target.
