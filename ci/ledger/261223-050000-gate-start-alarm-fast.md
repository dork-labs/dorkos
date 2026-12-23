---
id: 261223-050000
title: The gate-start alarm judges PRs four at a time, bounds every GitHub call, and reads an old head once
kind: incident-fix
status: proposed
actor: agent
gates: []
prs: []
hypothesis:
  metric: tracked.unalarmed-red-stretches
  baseline: 3
  baseline_source: 'Dec 23 2026: after the hourly gate-start alarm was approved at 00:55Z, its 01:17, 02:17 and 03:17 runs all ran past the 120 s their scheduled Bash call allows; the run lost the result and the 03:17 run sent a wrong "failed this hour" message. One run timed by hand at 04:35Z took 69.7 s; on Dec 23 ~22:50Z (15 open PRs) main''s script took 73 s, 44 s of it with RECHECK_SEC set to 0.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The alarm judged open PRs one after another (ledgers 261208-120500, 261222-150000,
261222-170000), each needing two to six GitHub calls, and the heal check's read of the old head
the last tick alerted on waited `RECHECK_SEC` (30 s) and re-read it by sha and by branch, though an
old head is expected to miss gates.

- **Four PRs at a time** (`PARALLEL`, default 4). Each writes its own files; they are read back in
  the order GitHub listed the PRs, so the lines and the exit code are what one at a time gave.
- **Every GitHub call has a deadline** (`CALL_TIMEOUT`, default 20 s, through `perl`'s `alarm`, as
  macOS has no `timeout`). A call killed by it fails like any failed call: exit 2.
- **An old head is read once.** A wrong answer there can only add or drop a `healed:` line, which
  the digest counts and no one is messaged about. The current head keeps the re-read and the
  check-runs backstop.

Timings on dork-labs/dorkos, Dec 23 ~22:50Z, 15 open PRs, load 8 to 13: before, 73 s (44 s with
the recheck wait at 0); after, 18 s, 14 s and 15 s, same output (`healed: #6067 ...`, exit 3). A
current head that really misses a gate still waits 30 s, now beside the other PRs, not after them.
The wrapper's overall 100 s deadline (ci-steward's bin) is a separate change.

Pinned in `scripts/test-gate-start-alarm.sh` (47 to 51 checks): two PRs judged at once, the first
slower, print in listing order; a call past its deadline exits 2 naming the read; the old head is
read by sha once. Removing the deadline fails 2 checks; dropping the single read fails 1.

Evaluate Jan 6: no hourly run over 60 s, and no run lost to the scheduled call's 120 s limit.
