---
id: 261209-180000
title: pr-gates passes an exact auto-revert of a main commit without a Security sign-off
kind: experiment
status: proposed
actor: agent
gates: [wf.pr-gates.pr-gates]
prs: []
hypothesis:
  metric: tracked.auto-revert-open-to-merge
  baseline: 180
  baseline_source: 'PR #5451 (Dec 9 2026), the auto-revert of a merge that turned main red: about 3 h open with pr-gates red on no-security-signoff and no merge, until a person stepped in. The only auto-revert PR since AUTO_REVERT went on; read from the PR by hand.'
  target: 60
  after_days: 14
ratchet-release: []
field-changes: []
---

Auto-revert's PR (`auto-revert/<sha12>`, one `git revert` commit, opened by the merge-tail app) could
never pass `pr-gates`: it wants Security's signed review or the cloud `security-verdict`, and the cloud
review does not run on that bot PR. So the revert sat red (PR #5451, about 3 h) and main stayed red,
which is the one thing auto-revert exists to stop.

`pr-gates-check.sh` now asks `scripts/ci/exact-revert-check.sh` when a head has no sign-off. It passes
only a same-repository PR into main, opened by `dorkos-merge-tail[bot]`, from `auto-revert/<sha12>`,
with one commit whose parent is on main, whose message reverts exactly one sha matching the branch,
that sha being a merged PR's commit in the parent's history, and whose tree equals reverting that sha
on the parent (`git merge-tree --merge-base`, the merge `git revert` runs) with no conflict. All of it
from GitHub and a blobless fetch of four commits; no label or title counts. Any failed read leaves the
old rule, so nothing new can pass on a read error. The queue's `signoff` leg takes the same answer.
The script joins the Security path list in all three homes.

Revert if an auto-revert PR that is a pure revert still waits on a person in pr-gates, if any PR other
than auto-revert's own passes pr-gates through this path, or if the check adds more than a minute to
pr-gates on an auto-revert PR.
