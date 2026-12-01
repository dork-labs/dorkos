---
id: 261128-184355
title: 'The owner-checks ratchet: every owner test in the server is classed, and the ones to move only fall'
kind: experiment
status: proposed
actor: agent
gates: [wf.lint.lint, wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
hypothesis:
  metric: 'tracked.owner-checks-counted'
  baseline: 77
  baseline_source: 'owner-checks.baseline.json at this branch, base 725af4ef21: counted 77 (a 54, d 23); allowed 236 (b 107, c 1, e 106, definition 22)'
  target: 77
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5331, step G1 of spec `member-checks` (§11). "May this member do this in this space" moves to one predicate the capability registry asks, a few sites at a time (G7 to G11). The ratchet holds the line while they do: from this merge, no owner test lands outside a classed, reasoned entry, and the entries only fall.

`apps/server/eslint-rules/owner-checks.js` is an ESLint rule in the server's lint (the required `lint` check). It reads syntax only: per file, a counted name called past its entry fails, so an editor shows a new owner test at once. `scripts/owner-checks/check-owner-checks.ts` (`pnpm check:owner-checks`) builds one TypeScript program over the server's source and counts by resolved binding (a renamed import, a re-export, a `const` alias or a destructured dependency still counts), and holds `apps/server/eslint-rules/owner-checks.baseline.json`: `counted` (classes a and d, each with the step that moves it) and `allowed` (b, c, e and the definitions, each with a reason). `--update` only lowers; `--base` refuses an entry raised or added, in either section. It joins `pnpm ratchet` (pre-push and the `typecheck` job's ratchet step) as the one ratchet that runs through the load gate, in the gate's commit mode (waits for a slot, never refuses; runs at once under CI), because building the program is about a type check's work on one core.

The real measure is `counted`, which should fall with each moving step until it is empty at G12: `jq '[.counted[][][] .n] | add' apps/server/eslint-rules/owner-checks.baseline.json`. `allowed` stays (spec §11.5) and only falls.

The price: about 20 s of one core per run (measured on the operator Mac at load ~14: program 5 s, count 15 s). The ratchets run at once, so pre-push's ratchet step should take about that much longer than its slowest other ratchet (max-lines, about 18 s); the `typecheck` job's ratchet step the same.

Revert or rework if the checker shows in the `typecheck` job's p90 by more than 30 s, if baseline conflicts between moving steps become a regular cause of DIRTY pull requests, or if callers work around it (an owner test renamed past the lists) instead of moving to the predicate.

The rule, the baseline and the checker join Security's path patterns in the same pull request (the workflow, the fixture and `tools/security-approve/Policy.swift`), so any change to an entry reaches Security through `pr-gates`.
