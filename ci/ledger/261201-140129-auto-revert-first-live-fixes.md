---
id: 261201-140129
title: The first live auto-revert's two failures, a missing label and a report that could not comment, are fixed
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-rolling-bisect.report, wf.ci-rolling-bisect.revert]
prs: []
hypothesis:
  metric: tracked.time-to-detect
  baseline: 1
  baseline_source: 'Dec 1 2026: the first live auto-revert (rolling-bisect run 46658845900 named #4833) opened no revert PR. auto-revert.sh asked gh pr create for the auto-revert label, which did not exist, after the branch was pushed. The report job got a 403 commenting on #4833 (pull-requests: read). ci-steward opened #4898 by hand.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The revert PR no longer asks for the `auto-revert` label when it opens. The label is added afterwards with
`gh pr edit`, created first if missing, and a failure there only warns. The report job gets
`pull-requests: write`, which an issue comment on a pull request needs (after-merge-alert.yml already has it).
The stub `gh` now refuses a `pr create` that names the label, as on Dec 1. Revert if a revert PR opens without
the label more than once.
