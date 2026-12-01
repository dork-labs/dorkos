---
id: 261130-230317
title: The repeat-ejection rule no longer counts release-window or not-held failures
kind: incident-fix
status: proposed
actor: agent
gates: [wf.queue-repeat-guard.door]
prs: []
hypothesis:
  metric: tracked.repeat-ejections
  baseline: 1
  baseline_source: 'Nov 30 2026: #4774 (head 98a855a) was taken out by queue-repeat-guard at 22:12:44Z for two release-window failures (19:07:05Z, 19:08:13Z), both from the 0.144.1 release freeze, after the freeze had cleared. It needed the requeue-ok label to go back in.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The repeat-ejection rule (`should-arm-automerge.sh` `repeated_failures`, which both merge-tail and
`queue-repeat-guard.sh` read) treats a required check that fails twice on one head as a real bug. Two
required checks read the repository's state, not the code: `release-window` fails for every queue entry
while a release freezes main, and `not-held` fails while a hold label is on. Two failures of either on
one head say nothing about the head, so they no longer count. A code check that fails in the same
ejection still counts (pinned in `scripts/test-should-arm-automerge.sh` and
`scripts/test-queue-repeat-guard.sh`, both directions; the five new rows fail with the rule removed).

Evaluate: no PR taken out for a repeat whose only checks are release-window or not-held, and the
genuine repeats of the 260923-095512 rule still caught. Revert if a held or frozen PR loops through
the queue (a hold should keep it out before then: merge-tail does not arm a held PR).
