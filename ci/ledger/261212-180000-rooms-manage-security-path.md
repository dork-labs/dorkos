---
id: 261212-180000
title: Security's main path list names the rooms' manage folder
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5150 (G8b PR 4, Security's Q5 on the plan, Dec 7). The room authority's
callers in `apps/server/src/services/rooms/manage/` now hand the caller's
viewer to the owner-only checks, and G9a moves more owner checks into this
folder. It joins `SECURITY_PATH_PATTERN` (workflow, reference fixture and
`Policy.swift`, byte-identical) as a folder entry after `rooms/messages/`, with
a parity row whose look-alike (`rooms/managed/`) stays off. The three
`manage/` file entries already on the list stay, and are now covered twice.
One existing parity row's look-alike (`manage/room-membership.tsx`) now
matches, so it moves beside the folder (`rooms/room-membership.ts`), which
stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only it is ever held
for a reason other than Security's read.
