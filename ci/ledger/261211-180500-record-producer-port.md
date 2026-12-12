---
id: 261211-180500
title: The services import rule names the record producer port
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13, D3's Codex secret-file record). A runtime that reports a
computer record calls `recordProducer`, which lived in
`session/turn-port/facts.ts`. Moving the Codex secret-file Activity line onto
the facts sink turned a type-only import (`ActivityService`, uncounted) into a
value import into `session`, raising `runtimes -> session` from 63 to 64. C13-4
and C13-5 would raise it once per runtime producer.

`recordProducer`, the one list of producers and the facts sink's record slot
move into `core/record-producer/record-producer.ts`, a new entry in `PORTS`
(`apps/server/eslint-rules/import-boundary.js`), approved by the architect on
2026-12-11. It imports no domain, only types from `packages/shared`.
`facts.ts` fills the slot in `setTurnFactsSink`, and `requireRecordSink` reads
the port's list; no second copy is kept. No pair is added or raised against the
base.

Hypothesis: only which import statements count changes; no job, trigger,
timing or required check moves, so no metric should. Revert if the port stops
being a leaf, or if a second producer list appears beside it.
