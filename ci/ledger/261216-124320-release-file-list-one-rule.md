---
id: 261216-124320
title: release-branch-contents refuses the blog post and media archive, like release-window
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [5747]
ratchet-release: []
field-changes: []
---

`packages/cli/scripts/release-branch/rules.ts` let a release commit add the version's blog post and product media archive, but `scripts/release-window-check.sh` refuses both on the back-merge. A release carrying them would pass `release-branch-contents` and then stall at the window. They ship in the notes PR off main, so the rule now refuses them too and both lists agree. Only narrows: nothing the window accepted before is refused. Nothing measurable should move. Revert if a release commit genuinely needs to carry either file; then widen the window in the same PR so the two stay one rule.
