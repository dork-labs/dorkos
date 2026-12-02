---
id: 261202-121638
title: Security's path list covers the chat route widening rule
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4978 (A1 ruling R6), from Security's sweep of #4974. The one rule that
decides whether a chat route change widens who outside may start turns with an
agent lives in `apps/server/src/lib/relay/`. On Security's call (t2d),
`SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical) gains the folder on its own line, and the parity test gets a
row for the real file, with a look-alike (`lib/relayx/`) that stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only this folder is ever
held for a reason other than Security's read.
