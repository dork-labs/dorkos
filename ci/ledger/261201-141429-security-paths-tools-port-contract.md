---
id: 261201-141429
title: Security's main path list gains the tools port contract and computer records
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5484 (step C10-1). The tools port's contract decides which run a DorkOS
tool call is bound to (`packages/shared/src/tools-port.ts`), and what a
computer reports for the space side to keep (`packages/shared/src/computer-records.ts`).
On Security's call (t2d, 2026-12-01), each joins `SECURITY_PATH_PATTERN`
(workflow, reference fixture and `Policy.swift`, byte-identical) on its own
line, with a parity row whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only these files is
ever held for a reason other than Security's read.
