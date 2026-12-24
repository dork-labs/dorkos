---
id: 261223-011442
title: Security's path list covers the rooms' browser-seat inner calls
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C15, spec `computer-side-starts-alone` §5.11 (slice 5). `control_ui`'s room writes
left `services/session/browser-seat/ui-control.ts`, which is on Security's list, for
internal capabilities in `services/rooms/seat/`: who a room-side inner call acts as
(`seat-room-caller.ts`), the room folders a placement check may read, and the write
itself. The code that decides who writes and in which room must stay as covered as
it was, so `SECURITY_PATH_PATTERN` (reference fixture and `Policy.swift`,
byte-identical) gains the folder on its own line, and the parity test gets a row for
a real file in it, with a look-alike (`rooms/seats/`) that stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that touch
this folder; no job, trigger, timing or required check moves, so no metric should.
Revert, with the line, if a PR touching only this folder is ever held for a reason
other than Security's read.
