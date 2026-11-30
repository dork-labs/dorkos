---
id: 261130-004926
title: Security's main path list gains the room turn door folder
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The room turn door (`apps/server/src/services/rooms/turn-door/`, added by
#4710) decides how a room turn is handed to an agent. It is Security's to read,
so the folder joins `security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex
fixture and `Policy.swift` on its own line, beside the room turn runner, with
a parity row whose look-alike sits outside the folder. Nothing measurable
should move. Revert only with the files.
