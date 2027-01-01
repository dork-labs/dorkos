---
id: 270101-173542
title: a failed queue build waits for the ejection itself, then starts the re-queue sweep
kind: incident-fix
status: proposed
actor: agent
gates: [wf.queue-ejection.wake, wf.queue-reentry.sweep]
prs: []
hypothesis:
  metric: tracked.ejection-late-reentry
  baseline: 5
  baseline_source: 'PR timelines of dork-labs/dorkos read 2027-01-01: 48 failed_checks ejections from 2026-12-18 to 12-31, 5 of them put back by dorkos-merge-tail more than 10 minutes later: #5768 (42), #5955 (34 and 16), #6104 (18) and #6556 (52). Only the cause of #6556 was read run by run; the others may include a head that was not green yet.'
  target: 1
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098. `queue-reentry` puts back what the merge queue took out, but two kinds of ejection never woke it:

- **Another check failed.** It starts when `test` or `pr-gates` finishes. #6559 failed in `browser-test` on Dec 31,
  which started nothing; it went back only because the build ahead of it happened to finish then.
- **The ejection came later.** GitHub takes a pull request out once the builds ahead of it have ended. #6559 went out 7
  minutes after its check failed. The 60-second wait of ledger 261230-110708 is too short for that.

**The change:** `queue-ejection.yml` starts on a failed queue build of all 14 workflows that hold a required check. It
reads the queue every 30 seconds until the pull request is out (at most 45 minutes), then dispatches `queue-reentry`.
If GitHub built the pull request again meanwhile, or it merged, it does nothing. The sweep and its rules are unchanged,
and its 60-second wait is gone.

**Cost:** one sleeping runner per failed queue build, about 3 or 4 a day in late December. The wait holds no app key
and does not block other sweeps.

**Revert** if waits often end at the cap, or if a pull request someone took out by hand goes back in. 261230-110708
ends here: read this entry on Jan 15, 2027 instead of that one on Jan 13.
