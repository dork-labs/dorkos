---
id: 261130-233306
title: rolling-bisect bisects from the newest run that passed the failing job family
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-rolling-bisect.next]
prs: []
hypothesis:
  metric: tracked.bisect-no-base
  baseline: 1
  baseline_source: 'Nov 28 2026: rolling-bisect answered "inconclusive no-green-run-before" for a browser-test failure on main, because the browser-test push runs on main had been red since Nov 26 10:31Z and no green push run was left to bisect from. rolling-bisect had no runs at all on Nov 26-27.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Step 2 of the thin-gates plan (DOR-5579). rolling-bisect's base G was the last fully green push run,
so once main was red for one reason, a second break could not be bisected: Nov 28 answered
`inconclusive no-green-run-before`.

G is now the newest completed push run before H that is green, or red with at least one of H's failure
families passed (every job of the family succeeded at the run's latest attempt; skipped or cancelled
jobs say nothing). The bisect then looks only for the families of H that passed at G
(`bisectFamilies`): one already failing at G is an older break. A run in the range that failed only in
other families while every bisected family passed is a good point at its first attempt. The newest such
run is never older than the last green one, so a range never gets longer than before. At most 20 red
runs' jobs are read in the search; a green run further back is still found unread. MAX_MERGES (16) and
every other inconclusive rule are unchanged, and a family that was red in every run read still gives
`no-green-run-before`.

Pinned in `scripts/test-rolling-bisect-family-base.sh`: the Nov 26-28 shape (an older family red at
every merge, a new one breaks: the new culprit is named), the same family already red (inconclusive, or
bounded by the earlier red run so a later merge is never blamed), the scan cap, and the decide rules.
Narrowing the bisect to the failing spec is out of scope: the whole spec set must run.

Limit: families are job names without the shard suffix, so two breaks in the same family (for
browser-test, two specs both in `browser-shard`) stay inconclusive; only a per-spec base would split
them.

Evaluate Dec 14: no `no-green-run-before` answer while an earlier push run in the window passed a
failing family. Revert if a family-base bisect names a merge that a re-run of its parent shows was not
the break.

Also (Nov 30, run 46531454487): a rolling push run inside the range that was cancelled by the next
merge made the bisect stop with `bisect-run-cancelled` before its first dispatch. Rolling runs are
routinely cancelled that way, so a cancelled push run now counts as no information about its commit
(ignored). Only a cancelled bisect run still stops the search.
