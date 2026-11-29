---
id: 261128-204840
title: Security's path list covers a continuation's carried start and the turn port's start contract
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

#4653 (T6d, DOR-5505) makes a chat message's continuation after a restart run
for the first time, so what a continuation carries is now a trust decision:

- `runs/recovery/continue-after-restart.ts`: which of the dead run's start a
  continuation keeps (its level, marks, identity) and which it drops.
- `runs/effects/start-payload.ts`: what a saved start may hold, and what every
  reader of it is allowed to see.
- `packages/shared/src/turn-port.ts`: the start contract both faces of the
  turn port parse.
- `session/turn-port/computer-turn-port.ts`: what the computer face refuses
  and what identity it writes for each origin.

Security asked for all four on #4653. The same entries are in the workflow,
the fixture and Policy.swift, with a parity row and a look-alike for each.
