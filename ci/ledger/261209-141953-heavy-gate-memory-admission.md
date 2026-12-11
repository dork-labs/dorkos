---
id: 261209-141953
title: The heavy gate admits one more job while memory and disk have room
kind: experiment
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
hypothesis:
  metric: tracked.gate-memory-admissions
  baseline: 0
  baseline_source: 'The rule did not exist before this change, so no job was ever started past the slot count (slots: 1 on the shared Mac, Dec 9 2026).'
  target: 10
  after_days: 7
ratchet-release: []
field-changes: []
---

Once every slot is taken, the first job in line may start too, up to 3 running, while free memory is at
least 40%, macOS reports normal memory pressure (`kern.memorystatus_vm_pressure_level` 1), at least
50 GB of disk is free, the newest running job has run a minute, and the load is under `maxLoad`
(`apps/server/src/services/core/load-gate/memory-room.ts`). Free memory and disk are the order line's
`local.heavy_second_*` numbers; a test holds them equal, and `pnpm heavy` passes the configured disk
floor in. Pressure stands in for the order line's swap limits: swap used on the shared Mac was 15.5 GB
at normal pressure on Dec 9, so a fixed swap limit would never have let a job in. Every such start logs
`memory had room` (server log, and the `pnpm heavy` run's output), which is how the metric is counted.

Target 10 a week: enough to say the rule fires on a normal week. The number it could make worse is
`tracked.machine-load` (available memory p10, swap p50).

Revert if `tracked.machine-load` available memory p10 falls by half in the after-window, if a pressure
warning or a disk-full is traced to a job this rule let in, or if the load passes `maxLoad` with three
running.
