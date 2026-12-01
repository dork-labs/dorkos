---
id: 261201-161726
title: Security's main path list gains installed package commands
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4440 (Security's ruling on the port of the commands list's person scope).
`apps/server/src/services/session/package-commands/` resolves and runs a
person's installed package command at hand-over, so it now decides what runs
in their chat.

On Security's call, it joins `SECURITY_PATH_PATTERN` (workflow, reference
fixture and `Policy.swift`, byte-identical) beside its nearest entry, with a
parity row whose look-alikes stay off. The person scope the commands list and
the Send door share moved from `routes/` to
`startup/steps/capability-wiring/command-chat-scope.ts`; both folders were
already security paths, and the parity row pins that it still is one.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only these files is
ever held for a reason other than Security's read.
