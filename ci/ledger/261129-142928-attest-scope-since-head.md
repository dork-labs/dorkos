---
id: 261129-142928
title: The queue reuses a PR head's fixtures or harness pass only when main changed nothing in that check's scope since
kind: experiment
status: proposed
actor: agent
gates:
  - wf.scripts-test.attest
  - wf.scripts-test.fixtures
  - wf.scripts-test.harness
prs: []
hypothesis:
  metric: 'gate.wf.scripts-test.fixtures.real_catches@merge_group'
  baseline: 0
  baseline_source: 'Nov 22-29: scripts-test queue entries reused the PR-head pass whenever it existed (attest, DOR-5130), so fixtures caught nothing in the queue, and one in-scope clash reached main instead (#4653 with #4707, run 46268668885; main red from 675bb1c, 2026-11-29 14:03Z).'
  target: 0
  after_days: 7
  slo: main-green
ratchet-release: []
field-changes: []
---

DOR-5535. Since DOR-5130 (ledger 261124-012610) a scripts-test queue entry skips `fixtures` and
`harness` when the same check passed on the PR's head. That head was tested against the main it
branched from, so a clash with a PR that merged since is never run before merge. On 2026-11-29 #4707 put
`services/runs/` and `session/turn-port/` on the security path list as folders, and #4653 had added
parity near-misses inside them. #4653's queue entry reused its head's pass (run 46268668885), main went
red on `security-path-parity.test.mjs`, and #4710 waited behind the forward fix (#4719). It is the first
such break counted against 261124-012610's revert line.

`scripts/attest-pr-check.sh` now takes the group's base and a scope mode. It lists the files main changed
since the PR head's merge base (`compare/<head>...<base>`). Because that base is never newer than the
main the PR was tested on, the list can only over-count. If any listed file is in the check's scope, or
on any doubt, it runs the real check. The scope is `scripts/scripts-test-scope.sh`: the harness list for
`harness`, and for `fixtures` that list plus the CI and tooling surface fixtures reads (`.github/`, which
holds the security path list's workflow and fixture homes and its parity test, `tools/` with
Policy.swift, `scripts/`, `ci/`, `.claude/`, `.agents/`, `.dork/`, `contributing/` and
`packages/ci-steward/`). lint, credential-free-build, openapi-fresh and codex-sandbox-macos keep the
unconditional reuse; their backstop is unchanged.

Baseline: in the week to Nov 29, every scripts-test queue entry whose PR head passed skipped both jobs.
One two-PR clash reached main (Nov 29).
Target: no break that fixtures or harness would catch in the queue reaches main. Fixtures runs on
under half of queue entries, at about a minute each.
Evaluate: Dec 6.

Revert if fixtures or harness runs on nearly every queue entry and costs more queue time than a
red main a week did, or if a clash in scope still reaches main through a reused pass.
