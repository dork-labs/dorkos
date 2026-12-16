---
id: 261215-230000
title: pr-gates passes the merge-tail app's release back-merge once it is proven against its tag
kind: experiment
status: proposed
actor: agent
gates: [wf.pr-gates.pr-gates]
prs: []
hypothesis:
  metric: tracked.backmerge-hand-signs
  baseline: 1
  baseline_source: 'PR #5732 (Dec 15 2026), the v0.154.0 back-merge: the cloud review denied its own helper on the app-authored PR (run 49701313652, 4 permission denials), posted no verdict, and pr-gates stayed red on no-security-signoff until a hand sign. The only back-merge since the daily release opened them; read from the PR by hand.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

A release back-merge (`release-backmerge/vX.Y.Z`, opened by the merge-tail app) could pass `pr-gates`
only with Security's signed review or the cloud `security-verdict`. The cloud review treats an app
author as untrusted and denies its one helper, so it posts no verdict, and every daily release's
back-merge waited on a person (#5732).

`pr-gates-check.sh` now asks `scripts/release-window-check.sh backmerge <pr> <head>` when a head has no
sign-off and is not an exact revert. It passes only the open PR into main, at that exact head, by
`dorkos-merge-tail[bot]` as a Bot, from `release-backmerge/vX.Y.Z` in this repository, that changes
VERSION and only release files, each proven against tag vX.Y.Z's commit with dorkos@X.Y.Z on npm:
release-window's rule 2, the same code. MERGE_FREEZE and RELEASE_HAND_PR count for nothing in this
mode. Any failed read leaves the old rule; an outside contribution never asks. The queue's `signoff`
leg takes the same answer. It is a backstop beside #5733, which lets the cloud review run on these
PRs: when that review passes, this path is never asked.

Revert if any PR other than the app's proven back-merge passes pr-gates through this path, or if a
back-merge carries anything its tag did not ship.
