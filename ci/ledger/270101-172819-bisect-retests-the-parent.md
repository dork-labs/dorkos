---
id: 270101-172819
title: the rolling bisect tests the merge before the suspect again before it blames one
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-rolling-bisect.next, wf.ci-rolling-bisect.report, wf.ci-rolling-bisect.revert]
prs: []
hypothesis:
  metric: tracked.wrong-auto-reverts
  baseline: 1
  baseline_source: '#6680 (merged Jan 1 2027, 02:34Z) reverted #6675. browser-test push run 53056492704 on a8c0b1d, the merge before it, ran 23:37Z-00:04Z and passed; push run 53063249210 on d2f9fd9 (#6675) failed from 00:36Z, and so did bisect run 53066337389. The failing test expected "Nov 24" with no year, which the app stops showing once UTC reaches the next year. main stayed red after the revert, went green with the test fix #6687, and #6675 landed again as #6689. Other merged reverts of the same 14 days were not re-checked.'
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

The bisect took any earlier pass of the merge before the suspect as proof. A pass from before midnight said nothing
about midnight, so a date was blamed on a commit.

Now, when the search is down to one merge, the merge before it must pass in a bisect run of the same origin, which
always starts after the failing run. An older pass makes `decide` dispatch that merge once more (THE CONTROL in
`scripts/rolling-bisect.sh`). It passes: the suspect is named, as before. It fails, and fails its one re-run: the
answer is `inconclusive parent-fails-now <sha>`, nothing is reverted, and `after-merge-alert.sh outside` writes that no
merge is the cause on the open failure issues, with one comment, since no revert is coming and a person must look.

Cost: one more bisect run (about 25 minutes on Jan 1) and at most one re-run, only when this bisect has not already
seen that merge pass. So a right revert can come that much later. The wait's cap goes from 240 to 300 one-minute reads
and the job's limit from 285 to 345 minutes to hold it.

Not covered: `auto-revert.sh`'s own path, for workflows that are not rolling, still trusts the parent's earlier run.

Pinned in `scripts/test-rolling-bisect.sh`, `-family-base.sh` and `-wait.sh` (the New Year case end to end) and
`scripts/test-after-merge-alert.sh`. Revert if a bisect that would have named a merge ends at the cap instead, or if
the control is dispatched twice for one origin.
