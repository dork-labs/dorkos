---
id: 261222-203000
title: pr-gates-check.sh's header no longer describes the retired arm-door and label waits
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [6002]
ratchet-release: []
field-changes: []
---

Comments only. The header of `scripts/pr-gates-check.sh` said "Today arm-door ... takes a PR back
out of the queue" and described someone waiting for sign-off labels before queueing. `arm-door.yml`
and the local arm script are retired, and `open-pr.sh` turns on auto-merge when a PR opens
(ci.md "Merging", Dec 22). The header now tells that in the past tense, and two pointers to the
deleted `arm-door.yml` are reworded. No behaviour changes: `test-pr-gates-check.sh` still passes 319.

Evaluate Dec 29: nothing to measure; confirm no reader was sent to a file that no longer exists.
