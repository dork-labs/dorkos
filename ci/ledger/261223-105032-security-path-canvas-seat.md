---
id: 261223-105032
title: Security's path list covers the canvas's inner reads and the seat files that call them
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C15, spec `computer-side-starts-alone` §5.11. The browser seat's canvas reads left
`services/session/browser-seat/ui-control.ts`, which is on Security's list, for
internal capabilities in `services/canvas/seat/` (what a chat's own canvas holds, and
one document off it), and for three browser-seat files that make the inner calls and
shape their answers: `room-canvas-write.ts`, `read-canvas-document.ts` and
`ui-state-report.ts`. What decides which canvas a call reads, and what it may write,
must stay as covered as it was, so `SECURITY_PATH_PATTERN` (reference fixture and
`Policy.swift`, byte-identical) gains the folder and the three files, listed by name as
`ui-control.ts` is, and the parity test gets a row for each with a look-alike that
stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that touch
these paths; no job, trigger, timing or required check moves, so no metric should.
Revert, with the lines, if a PR touching only these paths is ever held for a reason
other than Security's read.
