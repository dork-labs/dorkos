---
id: 261201-150500
title: Security's main path list gains the shell guard's audit line and the OpenCode call folder
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5469 (Security's S10). Two files now hold part of the shell guard's answer
outside its own folder:

- `apps/server/src/services/runtimes/claude-code/audit-tool-hooks.ts` writes the
  audit line for every refused shell command, one fixed reason per verdict.
- `apps/server/src/services/runtimes/opencode/events/session-event-mapper.ts`
  puts an OpenCode `bash` call's own `workdir` on its ask, which the guard reads
  as the folder the call starts in (#4890).

On Security's call, each joins `SECURITY_PATH_PATTERN` (workflow, reference
fixture and `Policy.swift`, byte-identical) on its own line beside its nearest
entry, with a parity row whose look-alikes stay off.

Hypothesis: only which PRs need Security's sign-off changes, by the few that
touch these two files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the files, if a PR touching only these files is
ever held for a reason other than Security's read.
