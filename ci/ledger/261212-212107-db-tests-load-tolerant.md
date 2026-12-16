---
id: 261212-212107
title: packages/db tests allow 30 s and judge the off-thread snapshot on the best of three
kind: incident-fix
status: proposed
actor: agent
gates: [wf.test.test-shard]
prs: []
hypothesis:
  metric: tracked.db-test-load-timeouts
  baseline: 3
  baseline_source: 'Architecture lane report, Dec 12 2026: PRs #5565, #5570 and #5586 each failed a required test shard on a packages/db test (snapshot-off-thread ratio; backup snapshotDaily, program-callers-migration and waker-off-since-migration at the 5 s default timeout). Each passed on re-run, locally and on main.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Every `packages/db` test opens a real SQLite file and runs every migration
first, so on a loaded runner one can pass the 5 s default with nothing wrong.
Each red cost the PR a ~50-minute CI round. The package's vitest config now
allows 30 s per test, which still catches a hang. The snapshot-off-thread test
compares the longest thread stall during a snapshot to an on-thread scrub of
the same database, and a noisy neighbour can stall one attempt on its own. It
now judges the best of three attempts; a VACUUM moved back onto the thread
blocks every attempt, so it still fails.

Quarantine was not used: the lane only excuses failures in merge-queue builds,
and on pull requests every failure blocks.

Revert if a real hang hides behind the longer timeout, or if
snapshot-off-thread passes while the scrub is on the thread.
