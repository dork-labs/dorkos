---
id: 261218-091500
title: The evals workflow moves to the check- group
kind: hygiene
status: active
actor: agent
gates:
  - wf.check-evals.structural
  - wf.check-evals.credentialed
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 4b of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"), split from batch 4 (ledger 261218-073000):
`evals.yml` → `check-evals.yml`, and its `name:` from "Evals" to
`check-evals`.

Its name is also a lookup key, so these move with it:

- `main-red-alarm.yml` listens to `check-evals`, and `scripts/main-red-alarm.sh`
  reads it as `check-evals|check-evals.yml|schedule`. A red nightly run now
  opens "main is red: check-evals".
- `scripts/red-budget.sh` leaves out both "main is red: check-evals" and the
  old "main is red: Evals", so a closed issue under the old title in the budget
  window still does not count. `scripts/test-red-budget.sh` has a row for each.

Gate ids in `ci/gates.yaml` and the live ledger entries that name them move to
`wf.check-evals.*`, so the steward's series for its two gates start fresh.
Paths in `ci/config.yaml`, `ci-steward` comments and tests, `test.yml`,
`contributing/ci-steward.md` and `packages/evals` follow. The row leaves
`pending` in `ci/workflow-names.yaml`.

Unchanged on purpose: the jobs, so no check name changes (neither is required),
and the secrets, which are repository secrets read by name, not tied to a
workflow path. No "main is red: Evals" issue was open on 2026-12-18. A renamed
file is a new workflow to GitHub: run history starts again.
