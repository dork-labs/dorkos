---
id: 261223-085830
title: 'The computer side import closure: what the computer roots reach may only shrink'
kind: experiment
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
hypothesis:
  metric: 'tracked.computer-closure-files'
  baseline: 712
  baseline_source: 'scripts/computer-closure/baseline.json measured at main 24520c7592: files 712, space 329, coreAuth 2, routes 0'
  target: 712
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5158, ahead of step C23 of spec `computer-side-starts-alone` (§7.4, §9 row C23). C23 builds a computer-only entry whose import graph holds no space-side file, no `services/core/auth/` file and no `routes/` file, and its own graph test comes with it. Until then nothing stops a seam step from pulling more into what the computer side loads: the computer wall counts a computer-side file's direct imports, not what they bring in.

`scripts/computer-closure/check-computer-closure.ts` starts from the two files the computer entry will start from (`services/session/turn-port/computer-turn-port.ts` and `services/runtimes/connector-mcp/listener.ts`), follows every relative value import (type-only ones are erased and skipped), and counts the files reached, those on the space side of `apps/server/eslint-rules/sides.json`, those under `core/auth` and those under `routes/`. At `24520c7592`: 712 files, 329 space, 2 `core/auth`, 0 `routes/`. Each may only fall: a rise fails, a drop passes with a note to run `--update`, and `--base` refuses a raised baseline. It is one more entry in `scripts/ratchets/registry.ts`, so `pnpm ratchet` runs it at pre-push and in the `typecheck` job.

Hypothesis: the closure does not grow while C2 to C22 land, and the `space` number falls toward zero by C23. The check reads about 700 files once with TypeScript's parser and adds no job, trigger or required check; it should not move the `typecheck` job's p90.

Revert or rework if baseline conflicts between concurrent seam PRs become a regular cause of DIRTY PRs, if it fails on a change that moved nothing onto the computer side (a resolver gap), or once C23's graph test lands and holds the same line, at which point this ratchet retires with it.
