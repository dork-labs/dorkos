---
id: 261230-110708
title: The re-queue sweep waits a minute after a failed queue build
kind: incident-fix
status: proposed
actor: agent
gates: [wf.queue-reentry.sweep]
prs: []
hypothesis:
  metric: tracked.ejection-idle-share
  baseline: 0.33
  baseline_source: 'PR timelines of dork-labs/dorkos, failed_checks ejections 2026-12-28 to 12-30: #6426 out 79 minutes (its author pushed a fix), #6447 back in 15 seconds, #6477 in 84 seconds. #6556 is left out of the ratio: 49 minutes out, and still out, when this was written.'
  target: 0.1
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098. When a queue build fails, two things happen at about the same time: `queue-reentry` starts,
and GitHub takes the pull request out of the queue. The sweep only puts back what is already out.

On 2026-12-30 the failed build finished at 10:18:22Z, the sweep read the list of pull requests at
10:18:37Z, and GitHub took #6556 out at 10:18:43Z. The sweep found nothing to do. No other build ran
and the schedule starts hours apart, so nothing started another one. The build had failed on a runner
with corrupted files, in packages the pull request does not touch.

**The change:** a sweep started by a queue build that did not succeed waits 60 seconds before it reads
the list. Every other start is unchanged, and so are the script, its rules and the job's permissions.
The job's limit is 5 minutes, and a sweep takes a few seconds.

**Read it** on Jan 13, 2027 from the pull requests' timelines. There are only a few ejections a week, so
also check each one by itself: how long after the ejection did the sweep read the list?

**Revert** if sweeps start hitting the 5-minute limit. If a pull request is still missed because GitHub
took longer than a minute, have the script look for the ejection instead of waiting longer.
