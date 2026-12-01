---
id: 261201-031027
title: Queue builds are not blamed for a test main already fails the same way
kind: experiment
status: proposed
actor: agent
gates: [wf.test.test-shard-count, wf.test.test-shard, wf.test.test-binary]
prs: []
hypothesis:
  metric: queue.batch_wasted_share
  baseline: null
  baseline_source: 'To read before activation: queue builds discarded while a main-red issue for test was open, Nov 17 to Nov 30, from the Actions runs API and the main-red issues.'
  target: 0.1
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5579, guardrail 3, the queue leg, under Security's ruling of Dec 1 (M1 to M5, S1 to S3). While
main's newest push run of test.yml is red and the main-red alarm's issue is open, a queue build was
ejected for the same test main fails, so every entry behind it paid for main's break.

`test-shard-count` now runs main's copy of `known-failures` (fetched from origin/main and run with no
install) on `merge_group` only. It lists the tests that failed, and never passed or flaked, in main's
newest push run of test.yml from this repository, each with its failure signature, for at most four
hours from the start of the red stretch. Each shard's and test-binary's `quarantine-gate --known`
excuses a listed test only when it fails with the same signature; every other refusal stands. The list
is empty for a fork or Dependabot PR, a change to a dependency file, any test on the Security path list,
on `ci/security/never-excuse.txt`, named census or parity, or under packages/ci-steward/, scripts/ or
.github/, and on any doubt. The census refuses `--known` in any workflow but test.yml and
browser-test.yml, or in any script under scripts/. browser-test's queue leg has no per-test gate yet,
so it is not wired. The list is also empty unless main's run holds one report per shard job `(i/N)` of
its latest attempt, for 1..N with one N, plus one per extra report job that ran, and no other (S4).

Entries queued ahead: this relies on the queue's ALLGREEN grouping (ruleset 19893973). M3 reads only
the entry's own PR and `HEAD^1..HEAD`. Under ALLGREEN each entry ahead has its own queue build under the
same M3 rules and must pass for anything behind it to merge. Under HEADGREEN a group merges on its last
entry's build alone, so switching (ledger 261031-091500) must first extend M3 to every PR in
`merge_group.base_sha..HEAD`.

Baseline: discarded queue builds during main-red stretches of test, Nov 17 to Nov 30. Target: under 10%.
Evaluate after 14 days. Revert if a queue build goes green on an excused test whose failure differed
from main's, or if a merged change is later bisected to a failure the list excused.
