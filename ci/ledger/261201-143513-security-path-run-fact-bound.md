---
id: 261201-143513
title: Security's main path list gains the run fact that links a tool binding to its run
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5484 (step C10-2). `packages/shared/src/run-fact-bound.ts` holds the
`bound` run fact: the space side links a loopback tool binding to the chat's
one live run from it, and the tools port later decides which run a DorkOS tool
call belongs to by that link. On Security's call (t2d, 2026-12-01), it joins
`SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical) on its own line, with a parity row whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this file; no job, trigger, timing or required check moves, so no metric
should. Revert, with the file, if a PR touching only it is ever held for a
reason other than Security's read.
