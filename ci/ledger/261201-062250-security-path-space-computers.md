---
id: 261201-062250
title: Security's main path list gains the computer record
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5168 (step W5). The computer record decides trust the gate reads later:
`linkedBy` (whether the space's owner linked a computer), its kind, and which
record a channel's row names. Three paths hold it: the domain
(`apps/server/src/services/space-computers/`), its shared shapes
(`packages/shared/src/space-computers.ts`, which also hold the fixed table a
link code's role is read from) and the boot that repairs it and decides
`linkedBy` for a repaired record (`apps/server/src/startup/space-computers.ts`).
On Security's call (t2d, 2026-12-01), each joins `SECURITY_PATH_PATTERN`
(workflow, reference fixture and `Policy.swift`, byte-identical) on its own
line, with a parity row whose look-alike stays off. The tables' schema folder
is already under `^packages/db/(drizzle|src/schema)/`.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only these files is
ever held for a reason other than Security's read.
