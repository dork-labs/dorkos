---
id: 261213-004613
title: Security's main path list names the wire receiver
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5292 (step W14-1). `apps/server/src/services/runs/wire-receipts/` decides
whether a report another computer sends is written, writes each one once, and
holds `remote-owner.ts`, the one place a remote run's owner is built and
compared, which every check of another computer's run reads. The folder joins
`SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical) on its own line, with a parity row whose look-alike stays off.
The broad `services/runs/` line already covers it; the explicit line keeps it
covered if that one is ever narrowed, as C13-1 did for `runs/records/`. The
channel's end (`services/core/hub-relay/records-receiver/`) and the frames
(`packages/shared/src/wire/`) are already covered by their folders' lines.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only it is ever held
for a reason other than Security's read.
