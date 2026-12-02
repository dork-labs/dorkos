---
id: 261201-202339
title: Security's main path list gains the loopback listener for Codex, OpenCode and Doe
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5484 (step C10-4). `apps/server/src/services/runtimes/connector-mcp/` is
the authenticated listener Codex, OpenCode and Doe reach DorkOS tools on: it
checks the bearer, builds the caller from the verified principal and lists
and calls only through the tools port. It was not on the list; on Security's
call (t2d, 2026-12-01) it joins `SECURITY_PATH_PATTERN` (workflow, reference
fixture and `Policy.swift`, byte-identical) on its own line, with a parity row
whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that
touch this folder; no job, trigger, timing or required check moves, so no
metric should. Revert, with the line, if a PR touching only it is ever held
for a reason other than Security's read.
