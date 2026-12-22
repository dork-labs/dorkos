---
id: 261219-230000
title: Four main-health workflows move to the ci- group
kind: hygiene
status: active
actor: agent
gates:
  - wf.ci-after-merge-alert.alert
  - wf.ci-auto-revert.decide
  - wf.ci-auto-revert.revert
  - wf.ci-rolling-bisect.find
  - wf.ci-rolling-bisect.next
  - wf.ci-rolling-bisect.report
  - wf.ci-rolling-bisect.revert
  - wf.ci-main-red-alarm.poll
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 6 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"): four of the workflows that watch main take the `ci-`
prefix, file and `name:` alike.

- `after-merge-alert.yml` → `ci-after-merge-alert.yml`
- `auto-revert.yml` → `ci-auto-revert.yml`
- `main-red-alarm.yml` → `ci-main-red-alarm.yml`
- `rolling-bisect.yml` → `ci-rolling-bisect.yml`

`red-budget.yml` stays pending for now: `daily-release.yml` wakes on its
`name:`, and that file is being reworked, so it is renamed after that work
lands.

No workflow listens to any of the four by name, so no `workflow_run` list
moves. The lists they keep of other workflows (`ROLLING_WORKFLOWS`,
`ROLLING_FILES`, the alarm's `WORKFLOWS`) name the watched workflows, not
these, and do not change.

Gate ids in `ci/gates.yaml` and the ledger entries that name them move to
`wf.ci-*`, so the steward's series for these eight gates start fresh. Paths in
scripts, their fixtures, the watched workflows' header comments,
`environment-jobs.test.ts`, a canary reason in `ci/config.yaml`, the
hand-read metrics in `ci/metrics.yaml` (which name the workflows to read with
`gh run list`) and `contributing/ci.md` follow. The four rows leave
`pending` in `ci/workflow-names.yaml`.

Unchanged on purpose: every job and concurrency group (no job is a required
check), the issue and comment markers (`<!-- main-red-alarm ... -->`,
`<!-- after-merge-alert ... -->`), the `auto-revert` label, and the
`auto-revert/<sha12>` branch names, which are keys that open issues and PRs
already carry. The bisect's decision records are artifacts found by name
across the repo, so a bisect in progress keeps its record. A renamed file is a
new workflow to GitHub: run history starts again.
