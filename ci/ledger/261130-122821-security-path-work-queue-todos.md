---
id: 261130-122821
title: Security's main path list gains the work queue and the to-dos (member checks G7)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Member checks step G7 (DOR-5337) moves the work queue's owner-only actions and
the to-dos' promise-source read onto `memberMay`, so both folders hold a
member decision Security reads (spec `member-checks` §16). Each joins
`security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex fixture and
`Policy.swift` on its own line, with rows in the gate's path-list test and two
look-alikes outside the folders that must not match. Nothing measurable should
move. Revert only with the files.
