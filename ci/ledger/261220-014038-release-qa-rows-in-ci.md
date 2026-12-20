---
id: 261220-014038
title: QA's release rows run in GitHub on P, and their result can serve as QA's GO
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-qa.rows
  - wf.release-qa.go-record
prs: []
hypothesis:
  metric: gate.wf.release-qa.rows.duration_p50@workflow_dispatch
  baseline: null
  baseline_source: 'None yet: release-qa.yml is new (DOR-5740). Until now QA ran its release rows on its own computer, and no run time was recorded.'
  target: 60
  after_days: 14
ratchet-release: []
field-changes: []
---

QA's release rows run in CI on P in under 60 minutes and their result can serve as
QA's GO (DOR-5740).

- `release-qa.yml` runs on main only, dispatched by `daily-release.yml` with
  `version` and `p`. Its first step re-validates both and re-derives P from fresh
  API state the way `scripts/daily-release.sh facts` does (release/v<version>
  exists and is newer than main's VERSION; P is the branch's merge-base with
  main), and fails unless it equals `p`. A successful run titled
  `release-qa v<version> <p> <tip>` is QA's result for exactly that version, P and release-branch tip.
- `rows` then checks out P (no stored credentials), builds and packs dorkos the
  way `cli-smoke-test.yml` does, packs npm's `latest` dorkos, installs
  Playwright's Chromium and runs `scripts/release-qa/run.sh prepare` and `rows`.
  This runs P's code, which is what it tests, in a job with `contents: read` and
  no secret.
- `go-record` (issues write only, no checkout) comments the validated `go.txt`
  line on the open `QA GO needed: v<version> at <p>` issue as a record. It
  carries no provenance line, so `scripts/release-gate.sh` does not count it.
- `scripts/test-release-qa-workflow.sh` pins the trigger, the guard, the
  permissions, the pinned actions, the input checks and the re-derive step (run
  against a stubbed `gh`).

Measure: the `rows` job's run time and conclusion on the next 3 releases
(target: under 60 minutes, and success wherever QA's own check agrees).

Revert if a run passes for a P QA's own check refuses, or if `rows` hits its
75-minute timeout on two of the three releases.
