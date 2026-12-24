---
id: 261224-105044
title: Security's main path list gains the remote hand-over and its boot steps
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step W15, Security's S4 on #6192). Four files decide what a run on
another computer may do, how long it may run, or what the home's own keys
leave on the record: the hand-over that builds and
signs a remote run's rules copy (`apps/server/src/startup/computers/remote-hand-over.ts`),
the audit rows for the home's signing keys (`apps/server/src/startup/hub/key-audit.ts`), the steps run
once the server listens (`apps/server/src/startup/steps/after-listen.ts`) and a
background copy's deadline (`apps/server/src/config/background-deadline.ts`).
Each joins the list (reference fixture and `Policy.swift`, byte-identical) on
its own line, with a parity row whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only these files is
ever held for a reason other than Security's read.
