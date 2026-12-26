---
id: 261226-110000
title: known-flakes lists the hook approval card test for two days, beside its fix
kind: hygiene
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098, list upkeep for 261224-001832 (flake-rerun). `HookApprovalCard.test.tsx` started failing now and then on 2026-12-26, after #6297 moved two of its tests to `pressAnswer`. The card focuses its title a frame after it opens, so the test's Enter could land on the title instead of the answer. By 11:00Z it had failed four `test` runs: #6313 (51931321920), a queue build (51920848527) and main twice (51926218492, 51933832685).

The same change makes both tests wait for that focus first. The list line is only for pull requests that went red before the fix: the sweep can re-run each once, and nobody has to touch the pull request. Remove the line after 2026-12-28.

No script or workflow change.
