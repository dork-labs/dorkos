---
id: 261230-142000
title: release-qa judges settled memory, and takes ten starts a side
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-qa.rows
prs: []
hypothesis:
  metric: gate.wf.release-qa.rows.duration_p50@workflow_dispatch
  baseline: 45
  baseline_source: 'Median wall time, in minutes, of the rows job in the six latest release-qa runs: 51867441075 (44), 51942426126 (30), 52111578483 (52), 52293509491 (47), 52522965734 (42), 52747912613 (46).'
  target: 60
  after_days: 14
ratchet-release: []
field-changes: []
---

release-qa run 52747912613 failed v0.168.0 on `memory` (2.21x) and `timing-boot`
(1.24x), three starts a side. Ten starts a side on the same code (run 52756353315)
passed both, at 1.05x and 1.06x. What was really wrong was a number the run printed
and did not judge: 30 s after start, memory was about 100 MB (1.20x) higher, and it
came from one merge, #6509: v0.168.0 with only that merge reverted measured 1.00x.

- **`memory-settled` is new** (PM, Dec 30): the reading 30 s after the first, median of
  ten, at most 1.10x the last published version. It is a required row. In six builds
  measured that day, ten starts a side, the two without #6509 read 1.00x and the four
  with it 1.20x or 1.21x.
- **`timing-boot` and `memory` take ten starts a side, not three.** They keep their
  medians and their bars (1.10x and 1.5x). Start-up has a fast and a slow mode, so the
  median of three can land in either by luck. Ten makes that less likely, not
  impossible.

`scripts/test-release-qa-rows.sh` holds the measured readings of four of those builds:
the two without #6509 pass `memory-settled`, and the two with it fail.

Seven more starts a side take about 10 minutes (85 s a pair, measured), so the slowest
recent run, 52 minutes, would take about 63: over its 60-minute aim, under its
75-minute timeout.

Measure: the job's run time over the next releases, and, by hand, whether any of the
three rows fails on a build that a second look finds unchanged.

Revert if `rows` hits its 75-minute timeout, or if `memory-settled` fails a build whose
settled memory did not change.
