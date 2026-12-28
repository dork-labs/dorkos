---
id: 261228-194500
title: The daily sweep lists stacked PRs that landed on main
kind: hygiene
status: proposed
actor: agent
gates: [wf.review-daily-sweep.sweep]
prs: []
ratchet-release: []
field-changes: []
---

`daily-sweep.sh` searched for merged PRs with `base:main`. A stacked PR keeps the branch below it as its
base, even when the queue lands it on main, so the day's list left it out. On Dec 28 it left out #6427,
#6441 and #6442. They had passed every required check before they merged; only the after-merge read missed them.

The search now takes every base. A PR based on another branch is kept only when GitHub says its merge commit is
on main, and one it cannot check is listed for a look by hand, as an unreadable PR already is.

Baseline: 3 merged PRs missing from the Dec 28 list.
Target: every PR that lands on main is in the count.
Pinned in `scripts/test-daily-sweep.sh`. Revert if the sweep lists PRs that never landed on main.
