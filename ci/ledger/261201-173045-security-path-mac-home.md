---
id: 261201-173045
title: Security's main path list gains a Mac as the home, the request classifier and the server role
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5170 (step W6). A Mac becomes the home other computers attach to, and four
paths now decide trust for it: the Mac home's domain
(`apps/server/src/services/core/mac-home/`: its pipes' listeners, which must
never let a far computer read as this computer, its link codes and its key),
the startup file that composes it and wires the owner check
(`apps/server/src/startup/mac-home/`), the request classifier that decides
what counts as this computer (`apps/server/src/lib/request-classifier.ts`),
and the server's role (`apps/server/src/lib/server-role.ts`), which the agent
computer's own dial gate reads. On Security's call (t2d, 2026-12-01), each
joins `SECURITY_PATH_PATTERN` (workflow, reference fixture and `Policy.swift`,
byte-identical), with a parity row whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only these files is
ever held for a reason other than Security's read.
