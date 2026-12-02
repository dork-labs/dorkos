---
id: 261201-084753
title: Security's main path list gains the files that pick the owner's room viewer (member checks G8a, the writes)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Member checks step G8a (DOR-5150), the writes: server work that acts as the owner gets its
room viewer from one helper (`services/rooms/service/owner-room-viewer-or-wait.ts`, on the
list already under `services/rooms/service/`). Security's P3 ruling on PR 4 adds three
entries, and its sweep of PR 3 a fourth, to `security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex fixture and
`Policy.swift`, each on its own line, all under `apps/server/src/`:

- `services/rooms/manage/room-turn-control.ts`, which stops a turn for a viewer, the
  revoked-mirror stop included;
- `startup/steps/team-room-relay-adapters.ts`, which keeps the team room's reconcile as the
  one job that waits for the owner account;
- `startup/relay-adapters.ts`, which hands the chat bridge the owner's viewer through the
  helper;
- `startup/steps/connector-events-approvals.ts`, which hands the doc channel the rooms'
  author facts and work space, the inputs of the viewer it makes for a claim's author.

Main list only. Each entry has a row in the gate's path-list test and a look-alike that
must not match. The server's census row now holds every file that calls a maker or the
helper to this list. Nothing measurable should move. Revert only with the files.
