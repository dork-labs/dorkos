---
id: 261225-032330
title: release-qa prints every memory reading by process, with a later one that is not judged
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-qa.rows
prs: []
hypothesis:
  metric: gate.wf.release-qa.rows.duration_p50@workflow_dispatch
  baseline: 42
  baseline_source: 'Median wall time, in minutes, of the five latest release-qa attempts that reached the timing rows: 51110512773 (27), 51387785916 attempt 2 (42), 51656955474 attempts 1 (44) and 2 (48), 51692597938 (22, no migration so no backup timing).'
  target: 60
  after_days: 14
ratchet-release: []
field-changes: []
---

release-qa run 51656955474 read v0.162.0 at 1100 MB against v0.161.0's 751 MB,
1.46x against the `memory` row's 1.5x bar. Its second attempt, on the same tip, read
745 MB against 759 MB, and the next release's run read the published v0.162.0 at
752 MB. The high run's cause is unknown and it has not repeated in those two runs.
The row kept only the median of three boots, so nothing was left to explain it.

- Each boot prints its judged reading split by process (name and pid, never a
  command line). One `ps` snapshot gives both the split and the number judged, so
  the parts add up to it.
- Each boot is read once more 30 s later. That reading is marked as not judged and
  a failed one changes nothing: it shows whether memory settles once start-up
  work is over.
- The `memory` row also lists all three judged readings a side.
- What is judged stays the same: the reading 5 s after `/health`, the median of
  three boots, the 1.5x bar. `scripts/test-release-qa-rows.sh` compares the verdict
  with the old formula over fixed readings.

Six boots wait 30 s more, so the job takes about 3 minutes longer: about 51
minutes on the slowest recent run, under its 60-minute aim and 75-minute timeout.

From this change on, `timing-boot`'s seconds are not comparable with earlier runs,
because each measured boot stays up 30 s longer before the next one. Its ratio still
is: both sides are treated the same.

Measure: the job's run time over the next releases, and, by hand, whether the next
high reading can be put down to one process or to start-up work.

Revert if `rows` hits its 75-minute timeout, or if a later reading ever changes
the row's result.
