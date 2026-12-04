---
id: 261201-130133
title: services/conversations is a Security path
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C7 (computer-side-starts-alone, DOR-5233) moves the three conversation folders out of services/session/
into one space-side home, services/conversations/: chat messages, the protected-source acceptance service
(private messages, which rechecks a source's authority right before its run starts) and work claims. Chat
messages and claims were on the list through two session entries; private messages was on neither. This
puts services/conversations/ on SECURITY_PATH_PATTERN, the reviewed fixture and Policy.swift on one line,
and drops chat-messages and session/claims from their old entries, with parity cases for each moved folder
and a look-alike miss. Nothing measurable should move. Revert if the folder is renamed or merged away.
