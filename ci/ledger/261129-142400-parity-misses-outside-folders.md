---
id: 261129-142400
title: three security path parity rows pick look-alikes outside the folders now on the list
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

#4707 put `services/runs/` and `services/session/turn-port/` on the security
path list as folders. Three parity rows #4653 added for single files inside them
used a look-alike in the same folder (`continue-after-restarts.ts`,
`start-payloads.ts`, `computer-turn-ports.ts`), which the folder entries now
match, so main's `fixtures` job went red at 2d9e2c9bc4.

The three look-alikes move outside those folders (`services/run/...`,
`session/turnport/...`), so each row again proves its entry is not a prefix
match. No entry changes; the three file entries stay (redundant beside the
folders, and removing them is the conflict-prone move). Nothing
measurable should move: hygiene. Revert if main's
`fixtures` job is red on these rows again.
