---
id: 261222-213252
title: The packaged Community proof also runs for the marked room post hold
kind: hygiene
status: proposed
actor: agent
gates: [wf.test.community-packaged]
prs: []
ratchet-release: []
field-changes: []
---

#5995 made a marked turn's room post ask first. A community member's @mention marks
the agent's turn, so the proof's attachment reply was carded and never posted. The
PR ran `community-packaged` for 21 seconds and tested nothing: the scope rule listed
none of the files it changed (rooms, core/capabilities, core/turn-power). The queue
skips the proof (DOR-5130), so it went red first on main, and #6015 reverted it.
`scripts/community-packaged-scope.sh` now lists the hold's files and the same-room
reply rule's files, with fixtures and near misses beside them.

Hygiene, not an experiment: the share of pull requests that run the proof moves
only for ones that touch these files. Revert an entry when its file is retired.
