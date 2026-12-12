---
id: 261212-012147
title: Security's main path list names the run-lifecycle emitter
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13-3). `apps/server/src/services/notifications/emitters/run-lifecycle.ts`
turns run endings into the person's error, limit and clear notices, and holds
the guard that wakes a failed run's agent only when the run is positively
unmarked (Security M6, DOR-3036). The file it replaces,
`notifications/emitters/session-lifecycle.ts`, held the same guard and was not
listed. On Security's read of the C13 design (t2d, 2026-12-11) it joins
`SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical) on its own line, with a parity row whose look-alike
(`run-lifecycles.ts`) stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this file; no job, trigger, timing or required check moves, so no metric
should. Revert, with the line, if a PR touching only it is ever held for a
reason other than Security's read.
