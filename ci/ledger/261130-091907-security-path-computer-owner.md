---
id: 261130-091907
title: Security's main path list gains the computer-owner check (member checks G10)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Member checks step G10 (DOR-5150) adds the computer-owner check,
`apps/server/src/services/core/computer-owner/`, which decides who owns this
computer for the local browser's thirteen owner checks (spec `member-checks`
§9). The folder joins `security-gate.yml`'s `SECURITY_PATH_PATTERN`, its
regex fixture and `Policy.swift` on its own line beside the step that wires
it, with rows for both in the gate's path-list test and a look-alike outside
the folder that must not match. Nothing measurable should move. Revert only
with the files.
