---
id: 261207-171910
title: The queue reuses a PR head's openapi-fresh pass only when main changed nothing in its scope since
kind: experiment
status: proposed
actor: agent
gates:
  - wf.docs-openapi-check.attest
  - wf.docs-openapi-check.openapi-fresh
prs: []
hypothesis:
  metric: 'gate.wf.docs-openapi-check.openapi-fresh.real_catches@merge_group'
  baseline: 0
  baseline_source: 'Since DOR-5130 (ledger 261124-012610) an openapi-fresh queue entry reuses the PR-head pass whenever it exists, with no base or scope (docs-openapi-check.yml attest, origin/main 42b2509da0, 2026-12-07), so it can catch nothing a reused pass missed in the queue.'
  target: 0
  after_days: 7
  slo: main-green
ratchet-release: []
field-changes: []
---

DOR-5130 follow-up. Ledger 261129-142928 (DOR-5535) made the queue's attest for `fixtures` and
`harness` refuse a PR head's pass when main changed a file in the check's scope since that head's
merge base. `openapi-fresh` kept the unconditional reuse. Its failure is the same two-PR shape: two
PRs that each touch an API schema or regenerate `docs/api/` can each pass on their own head, merge
clean, and leave a stale spec or API client on main. Only the push-to-main run and
after-merge-alert.yml catch that today. The coordinator's arm script also keeps its generated-file
stale-base pass switched off until this lands, because it would rest on the same reuse.

`scripts/scripts-test-scope.sh` gains an `openapi` mode: the list the workflow's pull-request scope
step already carried (the generators' inputs, the generators, their committed output and the
workflow itself), moved into the script so the scope step and the queue attest read one copy. The
attest now passes the group's base and that mode, the same call `fixtures` makes. Until this merges,
main's scope script has no `openapi` mode, so attest gives no verdict and the real check runs: it
fails toward running.

Baseline: every openapi-fresh queue entry whose PR head passed skips the regeneration, whatever main
changed.
Target: no stale spec that openapi-fresh would catch in the queue reaches main. The real check runs
only on entries where main changed a file in its scope since the PR head's base (about four minutes
each).
Evaluate: Dec 14.

Revert if openapi-fresh runs on nearly every queue entry and costs more queue time than a red main a
week did, or if a stale spec still reaches main through a reused pass.
