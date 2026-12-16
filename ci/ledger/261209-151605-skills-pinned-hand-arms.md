---
id: 261209-151605
title: Skills, the PR watcher and the merge guard's advice pin the head on every hand arm
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`contributing/ci.md` now says a hand arm is `gh pr merge --auto --match-head-commit <sha> <n>` (Dec 9). The skills, the PR watcher's remedies and the merge guard's refusal text still taught the unpinned form, so an agent could arm a head nobody checked. This changes only advice text and fixtures: the guard refuses exactly what it refused before (admin, REST and GraphQL merges), and its test adds one allow case for the pinned form. Nothing measurable should move. Revert if the pinned form is ever refused by the merge guard or by GitHub for a valid head.
