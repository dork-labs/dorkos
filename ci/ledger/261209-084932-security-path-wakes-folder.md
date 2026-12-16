---
id: 261209-084932
title: Security's main path list names the wake registration store
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-3563, step O3 of `specs/one-wake-and-watchers`. The new
`apps/server/src/services/runs/wakes/` folder records which chat a watcher may
wake, so Security asked for it by name in `SECURITY_PATH_PATTERN` (workflow,
reference fixture and `Policy.swift`, byte-identical) beside its nearest entry,
with a row in `security-gate.test.mjs`. The wider `services/runs/` entry
already covered it, so no file changes side.

Hypothesis: nothing measurable moves; no PR's set of security paths changes,
and no job, trigger, timing or required check moves. Revert, with the files,
if a PR touching only this folder is ever held for a reason other than
Security's read.
