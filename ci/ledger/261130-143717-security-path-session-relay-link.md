---
id: 261130-143717
title: Security's main path list gains the shared link messages
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5286 (step W2). `packages/shared/src/session-relay-link.ts` holds the link
code, the link request and answer, and the exact bytes both ends sign: it
decides which key a computer pins and, from W2, sits under the v2 answer that
names a computer's role. It was off Security's path list; W1's parity row even
used it as the look-alike that stays off. On Security's call (t2d,
2026-11-30), `^packages/shared/src/session-relay-link\.ts$` joins
`SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical) on its own line, with a parity row whose look-alike
(`session-relay-links.ts`) stays off; the `session-relay.ts` row takes
`session-relays.ts` as its look-alike instead.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch this one file; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only this file is ever
held for a reason other than Security's read.
