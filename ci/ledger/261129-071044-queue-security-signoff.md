---
id: 261129-071044
title: the merge queue takes the same Security sign-off pr-gates takes at entry
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

pr-gates admits a PR to the queue on Security's signed review marker for its
head or the cloud Security lens's passing verdict (DOR-5119). With no Security
App set, the queue's two security legs (security-gate's `merge_group` run and
security-verdict's queue verdict) still asked for the `security-reviewed` label
at each head, so a PR admitted on its sign-off before the label went on was
ejected with "no security-review success" (#4654, #4660, #4676, and #4677
twice).

Both legs now ask `scripts/pr-gates-check.sh signoff <pr> <head>`, the decision
pr-gates' own `run` now shares, for each queued PR at its pinned head. `hold`
still refuses, a missing P0 list still refuses, App mode is unchanged. Both queue
jobs gain `issues: read` for the marker comment. No gate is added and no
required check changes: hygiene.

Revert if a queued PR whose head carries a verifying signed review marker or a
passing `security-verdict` is still ejected by `security-gate` or
`security-review`, or if either queue job's run grows by more than a minute.
