---
id: 261229-234437
title: The typecheck step checks the packages beside the server two at a time
kind: incident-fix
status: proposed
actor: agent
gates: [wf.typecheck.typecheck]
prs: []
hypothesis:
  metric: tracked.typecheck-memory-peak-mb
  baseline: 14415
  baseline_source: 'Highest "memory: N MB used" notice in the two typecheck jobs that ran with the server split out, #6524 itself (job 162868941658, 14634 MB) and its queue run (job 162881897428, 14195 MB) on 2026-12-29; the median is 14415.'
  target: 14000
  after_days: 7
ratchet-release: []
field-changes: []
---

DOR-5098. 261229-224908 (#6524) moved the server's typecheck into a call of its own. That ended the
swapping, but the first call, with every other package, still passed 14 GB in both runs. That entry
says what to do then: lower the first call's concurrency to 2. This does it.

**Cost:** the first call gets longer. With three at a time it took 6.2 and 6.3 minutes, and the whole
job 12.1 and 12.4 minutes of its 20.

**Read it** on Jan 5, 2027 together with 261229-224908: the memory peak in a sample of runs, and the
job's p50 and p90.

**Revert** if it adds more than 2 minutes to the job's p50. Then go back to three at a time and move
evals into the server's call, one after the other.
