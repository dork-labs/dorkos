---
id: 261201-034525
title: Going past the test budget is a report, not a failing check; the weekly prune lowers it
kind: experiment
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
hypothesis:
  metric: gate.wf.typecheck.typecheck.ejections_caused
  baseline: 3
  baseline_source: 'test-ratio ejected #4734 and #4735 and failed #4789 at pre-push the week of Nov 24; on Dec 1 apps/server went over on main itself (f10bbbf665: 930,063 test lines against 774,857 source, 1.2003 against 1.2), so every PR adding server tests failed (t8).'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The test budget (ledger 261123-220533) is a whole package's budget. Failing a PR when the package is over
blocks whichever PR lands after it ran out, whoever spent it. That is an order-dependent race like DOR-5556,
and it costs agents wait time, which Dorian's Nov 30 stance ("the most aggressive stance possible") puts
above an escaped regression. 261123-220533 measured only typecheck duration, so there is no evidence the block
shrank tests beyond what the weekly prune does.

Now `over` is printed (`::warning::` in CI) and never fails. `new`, `raised` and `dropped`, the integrity
checks against a budget loosened by hand, still fail. The weekly prune (`pruning-tests`, owner QA) lowers
the ceilings with `--update`, which still exits 1 while a package is over.

Evaluate in 14 days: zero test-ratio ejections, and whether the weekly prune keeps apps/server's ratio from
climbing. Revert if a package's test lines grow more than 5% in 14 days with the prune running.
