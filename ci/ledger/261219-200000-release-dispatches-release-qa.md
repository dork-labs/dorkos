---
id: 261219-200000
title: The release dispatches release-qa, and its green run is QA's GO
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.advance
  - wf.daily-release.qa-ask
  - wf.release-publish.gate
prs: []
hypothesis:
  metric: tracked.release-pr-merge-to-tag-minutes
  baseline: null
  baseline_source: 'Before this change the tag waited for a `dorkos-qa-go v1` comment that QA posts from a local check; 0.148.0 to 0.157.0 each waited on a person or QA heartbeat for that GO (DOR-5689). Not measured per release yet; the first three releases after this lands set the number.'
  target: 60
  after_days: 14
ratchet-release: []
field-changes: []
---

With release-qa dispatched by the release itself and its success accepted as
QA's GO, a release tags with no local QA GO (DOR-5740).

- `scripts/release-gate.sh` rule 5: a GO comment counts as before, or a
  release-qa run does, read from
  `actions/workflows/release-qa.yml/runs?event=workflow_dispatch&branch=main`.
  Security's rule, checked by `decide` on every field of every run (never the
  query's filter alone): path `.github/workflows/release-qa.yml`, head_branch
  `main`, event `workflow_dispatch`, this repository, completed, success, and
  display_title exactly `release-qa v<X.Y.Z> <P> <tip>`, compared as a string. A
  failed read refuses as unreadable. The refusal text with no GO is unchanged,
  so the cut and `qa-go-ask.sh parse` read it as before.
- `scripts/daily-release.sh`: when the tag waits for QA's GO alone, `facts`
  asks the gate's new `qa-run` (same checks) for that version and P. `decide`:
  none is `QA <X.Y.Z> <P>`; a run going waits; a failed run refuses and is
  never dispatched again on its own; a green one leaves the gate answer standing.
- `daily-release.yml`: `advance` takes `qa`; the dispatch step runs
  `gh workflow run release-qa.yml --ref main -f version -f p` with the
  actions-write app token and waits until GitHub lists the run under its exact
  title. `qa-ask` also opens the QA GO issue on the QA step, so the human path
  stays visible.
- The GO binds to the release-branch tip tested: release-qa.yml takes `tip`, refuses unless the live branch is there, and a green run for an older tip (a pick landed since) is no GO and `qa-run` says none, so the QA step dispatches the new tip.

Measure: release PR merge to tag time on the next 3 releases (target: under an
hour each, with no `dorkos-qa-go` comment needed).

Known gap: until release-qa.yml is on main, the gate's runs read fails, so every
cut and tag refuses as unreadable. release-qa.yml lands first or in the same
change. Adding `release-qa` to daily-release.yml's `workflow_run` list (so its
finish wakes the release) is a follow-up once the workflow exists.

Revert if a release tags on a release-qa run that did not check that P, or if
the QA step dispatches release-qa again after a failed run.
