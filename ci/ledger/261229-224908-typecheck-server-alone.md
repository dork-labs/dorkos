---
id: 261229-224908
title: The server's typecheck runs on its own, after every other package's
kind: incident-fix
status: proposed
actor: agent
gates: [wf.typecheck.typecheck]
prs: []
hypothesis:
  metric: tracked.typecheck-memory-peak-mb
  baseline: 15670
  baseline_source: 'Highest "memory: N MB used" notice in each of 8 green typecheck jobs from 2026-12-29 20:32 to 21:27Z, pull requests and queue alike: 15261, 15369, 15519, 15644, 15695, 15708, 15713 and 15754 MB; the median is 15670. The runner has 16 GB. Five earlier jobs from Dec 26 to 27 read 14744 to 15476.'
  target: 14000
  after_days: 7
ratchet-release: []
field-changes: []
---

DOR-5098. On 2026-12-29 the typecheck job on #6521 stopped answering about 8 minutes into this step
and was cancelled at the 20-minute limit. It left no log, so running out of memory is the likely
cause, not a proven one. What is measured is that every sampled run peaks within 0.3 to 0.8 GB of
the runner's 16 GB, most of them swapping.

261019-173057 capped turbo at three tasks at once and said to retune if the peak passed 14 GB again,
by a smaller heap or by splitting the step. The server's own check now peaks near 8.7 GB (measured
on a Mac), so a smaller heap would fail it. This splits the step.

**The change:** one turbo call checks everything but the server, three at a time as before. A second
call then checks the server alone. Both always run, and either one failing fails the step. A dry run
of both lists the same 89 tasks as the single call.

**Cost:** the job gets longer, because nothing runs beside the server. Its time on Dec 28 was p50
12.0 min and p90 14.1 min on pull requests (87 runs), with a 20-minute limit.

**Read it** on Jan 5, 2027: the highest memory notice in a sample of runs, and the job's p90.

**Revert or retune** if the job's p90 passes 17 minutes, or if the first call alone still peaks above
14 GB (then lower its concurrency to 2).
