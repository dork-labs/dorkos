---
id: 261209-134003
title: The heavy gate stops blocking commits, frees idle holders and admits by free memory
kind: experiment
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
hypothesis:
  metric: tracked.gate-light-job-wait
  slo: local-commit
  baseline: 696
  baseline_source: 'Dec 8-9 2026 evidence from the lead: builders waited about 11.6 h on git commit in the load gate (one slot, slots: 1) while a demo held that slot for 4 h, the hard cap. Read from the chats, not measured by the collector.'
  target: 1
  after_days: 7
ratchet-release: []
field-changes: []
---

Three changes to the app's load gate (`apps/server/src/services/core/load-gate/`, `scripts/load-gate/`):

1. **`git commit` and `git push` are light.** The commit hook lints only staged files (DOR-5629) and CI is
   the gate, so they no longer wait in the line. Moves `tracked.gate-light-job-wait` (the metric above).
2. **An idle `pnpm heavy` holder gives its slot back.** A job whose process tree uses under 1% of a core for
   10 minutes (`IDLE_MINUTES`, `IDLE_CPU_SHARE` in `scripts/load-gate/process-tree.ts`) releases its turn and
   keeps running; nothing is signalled. Second number to read: `tracked.gate-slot-idle-minutes`, baseline
   240 (the demo, Dec 8-9), target at most 11.
3. **One more job while memory allows.** Once every slot is taken, the first in line may start, up to 3
   running, while free memory is at least 40%, swap in use is under 12288 MB, the newest job has run a
   minute, and the load is under `maxLoad` (`memory-room.ts`; the order line's `heavy_second_*` numbers).
   The number it could make worse: `tracked.machine-load` (swap p50, available memory p10).

Not covered: a chat's own slot (the claude-code hook, Codex). Its owner is the DorkOS server, which never
learns the command's pid, so there is no tree to watch; a Claude Code call gives its slot back when the
call ends, and a Codex command when it completes.

Revert 2 if a job that was really working (a long download, a test waiting on a service) loses its slot
and the machine overloads. Revert 3 if swap or the load rises past the order line's limits while three run,
or `tracked.machine-load` swap p50 grows by more than 2 GB in the after-window. Revert 1 only if a commit
or push hook is found to run a full build again.
