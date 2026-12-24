---
id: 261224-081500
title: 'The computer closure counts from the computer entry, and core/auth leaves it'
kind: experiment
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
hypothesis:
  metric: 'tracked.computer-closure-files'
  baseline: 591
  baseline_source: 'scripts/computer-closure/baseline.json measured on feat/c23a-computer-entry: files 591, space 205, coreAuth 0, routes 0, before the roots widen'
  target: 591
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5158, step C23a of spec `computer-side-starts-alone` (§7.3, §7.4). Two changes to the numbers `scripts/computer-closure/check-computer-closure.ts` holds, each a re-measure the `--update` flag cannot make because one number rises.

**C12, the two `core/auth` chains cut.** `requestCodeForHash`, a read-aloud fingerprint, moved from `core/auth/step-up/` to the kernel folder `core/request-code/`, and the sign-in check notification rows moved from `core/auth/factors/` to `notifications/declared/`, beside the registry that reads them. `coreAuth` falls from 2 to 0. `space` rises from 204 to 205 with no new file on the graph: the notification rows were counted as front-door code under `core/auth` and are now counted where they live, on the space side. `files` is unchanged at 591.

**C23a, the roots widen.** The computer entry (`apps/server/src/computer-entry.ts`) and its computer step (`startup/compose/computer.ts`) join the two roots, because the entry is what the computer side now starts from. `files` rises from 591 to 719 and `space` from 205 to 280, what the entry reaches; `coreAuth` and `routes` stay 0. Those two are also held by the entry's own import-graph test (`apps/server/src/__tests__/computer-entry-imports.test.ts`), which forbids them in code; its allow list holds the space-side and front-door files and may only shrink.

Hypothesis: from here the numbers only fall, as C23b moves the space files off the entry's graph. Revert if the two checks disagree about the entry's graph, at which point this ratchet retires in favour of the graph test.
