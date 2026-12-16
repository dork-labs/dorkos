---
id: 261211-154438
title: Security's main path list names the record writers and the record schemas
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13-1). `apps/server/src/services/runs/records/` decides
whether a computer's record is accepted: where it came from, its run or chat,
and its actor. `packages/shared/src/computer-records/` holds the schemas those
records parse with. On Security's read of the C13 design (t2d, 2026-12-11),
both join `SECURITY_PATH_PATTERN` (workflow, reference fixture and
`Policy.swift`, byte-identical) on their own lines, with a parity row each
whose look-alike stays off. The broad `services/runs/` line already covers the
writers; the explicit line keeps them covered if that one is ever narrowed. The
schema folder was not covered before (the list named only
`computer-records.ts`).

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these folders; no job, trigger, timing or required check moves, so no
metric should. Revert, with the lines, if a PR touching only them is ever held
for a reason other than Security's read.
