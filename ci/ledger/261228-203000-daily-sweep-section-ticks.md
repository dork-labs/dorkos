---
id: 261228-203000
title: A tick in the daily sweep counts only in the section it was made in
kind: hygiene
status: proposed
actor: agent
gates: [wf.review-daily-sweep.sweep]
prs: []
ratchet-release: []
field-changes: []
---

`daily-sweep.sh` keeps ticks when it rewrites the issue, but it read them by PR number alone. A PR listed under
two sections, such as Design and QA, came back ticked in both after one reviewer ticked it.

Ticks are now read with the heading above them, so each reviewer's tick stays in their own section.

Baseline: one tick on a PR listed twice marks both items at the next rewrite.
Target: no item is ticked that its own reviewer did not tick.
Pinned in `scripts/test-daily-sweep.sh`. Revert if a rewrite loses a tick.
