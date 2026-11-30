---
id: 261129-052551
title: Security's main path list drops the tasks reach's own line, now covered by the reach folder (C9b-3)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C9b-3 (DOR-5483) moves C9a's `apps/server/src/startup/task-tool-reach.ts` into
`apps/server/src/startup/agent-tool-reach/`, the one folder every converted
tool group's reach lives in (ledger `261129-022245`). That folder is already on
the main list, so the file's own line goes from `security-gate.yml`'s
`SECURITY_PATH_PATTERN`, its regex fixture and `Policy.swift`; the parity row
now names the new path, with the old one as the look-alike that stays off.
Coverage is unchanged: the file stays a Security path, by its folder. The
chat-connection tools' reach, `relay-tool-reach.ts`, joins the same folder.
Revert only with the move.
