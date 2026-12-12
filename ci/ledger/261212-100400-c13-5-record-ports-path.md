---
id: 261212-100400
title: Security's main path list names the record ports boot step and the carried level's writer
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13-5). `apps/server/src/startup/records/record-ports.ts` hands the run
record's writers their mark, seat, beat and config ports and the record
producers their record keys; `services/conversations/chat-origin/carried-level.ts`
decides a carried level's new id from the space's own data. Both join
`SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical) on their own lines, after the record producer port, each with a
parity row whose look-alike (`startup/record/record-ports.ts`,
`services/conversation/chat-origin/`) stays off. `carried-level.ts` is already
under `services/conversations/`; its own line keeps it listed if that one is
ever narrowed, as `chat-rekey.ts`'s does.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these two files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the lines, if a PR touching only them is ever held
for a reason other than Security's read.
