---
id: 261209-141952
title: An idle pnpm heavy job gives its slot back
kind: experiment
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
hypothesis:
  metric: tracked.gate-slot-idle-minutes
  baseline: 240
  baseline_source: 'Worst case, not a median (no median was measured): Dec 8-9 2026, a demo held the one heavy-job slot for 240 min, the hard cap, while builders waited. Read from the chats by the lead, not by the collector.'
  target: 11
  after_days: 7
ratchet-release: []
field-changes: []
---

`scripts/load-gate/turn.ts` reads its job's process tree once a minute (`ps -A -o pid=,ppid=,time=`,
no command lines). Under 1% of a core for 10 minutes (`IDLE_MINUTES`, `IDLE_CPU_SHARE` in
`scripts/load-gate/process-tree.ts`), it gives the slot back and says so; nothing is stopped or
signalled. `docker` and `docker-compose` jobs are left out: the daemon does their work outside the tree.

A released job that gets busy again runs outside the line (its tree carries `DORKOS_HEAVY_SLOT_HELD`, so
it never queues again) and is told so once. Not covered: a chat's own slot (the server owns it and never
learns the command's pid; a Claude Code call gives it back when the call ends, a Codex command when it
completes).

Revert if a job that was really working (a long download, a test waiting on a service) loses its slot
and the load passes `maxLoad` because of it, or if "is busy again" lines show released jobs commonly
coming back to heavy work.
