---
id: 261212-103223
title: Security's main path list names the space side's notice port folder
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13-3, carried in C13-5 at Security's request).
`apps/server/src/services/notifications/computer-records/` holds the notice
port that renders a computer's `notice` record from the space side's own
registry and names an agent only from Mesh. It joins `SECURITY_PATH_PATTERN`
(workflow, reference fixture and `Policy.swift`, byte-identical) as a folder
entry, after the carried level's writer, with a parity row whose look-alike
(`notifications/computer-record/`) stays off. No existing parity row has a miss
path under the new folder, so no look-alike row starts to match.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only it is ever held for
a reason other than Security's read.
