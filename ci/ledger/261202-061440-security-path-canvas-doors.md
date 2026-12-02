---
id: 261202-061440
title: Security's path list covers the canvas document doors
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [4984]
ratchet-release: []
field-changes: []
---

DOR-5595 (PR 2 of 2). A canvas document's reads moved onto the capability
mount, and their capabilities live in a new folder,
`services/canvas/doc-channel/doors/`: who a caller is to a document, and an
agent's binding to its document token. The folder beside it,
`doc-channel/http-composition.ts`, is already on Security's list. On
Security's call (t2d, 2026-12-02), `SECURITY_PATH_PATTERN` (workflow, reference
fixture and `Policy.swift`, byte-identical) gains the folder on its own line,
and the parity test gets a row for a real file in it, with a look-alike
(`doc-channel/doorsx/`) that stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only this folder is ever
held for a reason other than Security's read.
