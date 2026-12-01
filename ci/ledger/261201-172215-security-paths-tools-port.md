---
id: 261201-172215
title: Security's main path list gains the tools port
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5484 (step C10-3). `apps/server/src/services/tools-port/` decides which
run a DorkOS tool call belongs to and refuses every other call (its tool source,
`startup/agent-tool-reach/registry-tool-source.ts`, is already under the
`startup/agent-tool-reach/` line). On Security's call (t2d, 2026-12-01), it joins `SECURITY_PATH_PATTERN` (workflow, reference
fixture and `Policy.swift`, byte-identical) on its own line, with a parity row
whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch it; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only it is ever held
for a reason other than Security's read.
