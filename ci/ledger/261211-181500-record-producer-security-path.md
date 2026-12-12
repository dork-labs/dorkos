---
id: 261211-181500
title: Security's main path list names the record producer port
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13, D3's Codex secret-file record).
`apps/server/src/services/core/record-producer/` is the one way turn code
reports a computer record, and it holds the slot those records go to (ledger
`261211-180500`). It joins `SECURITY_PATH_PATTERN` (workflow, reference fixture
and `Policy.swift`, byte-identical) on its own line, among the record and
turn-port entries, with a parity row whose look-alike
(`core/record-producers/`) stays off. Asked for by C13-1's owner on review.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only it is ever held for
a reason other than Security's read.
