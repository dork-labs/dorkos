---
id: 261218-073000
title: Six advisory workflows move to the check- group
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 4 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"). Each file and its `name:` take the `check-` prefix, for
checks that inform and never gate:

- `app-frame-browser.yml` → `check-app-frame-browser.yml`
- `thin-pr-shadow.yml` → `check-thin-pr-shadow.yml`
- `site-build.yml` → `check-site-build.yml`
- `harness-windows.yml` → `check-harness-windows.yml`
- `windows-custody-witness.yml` → `check-windows-custody-witness.yml`
- `windows-ordinary-smoke-witness.yml` → `check-windows-ordinary-smoke-witness.yml`

`after-merge-alert.yml` listens to the two new names, and the census checks
it. Gate ids in `ci/gates.yaml`, `ci/config.yaml` and every live ledger entry
that names them move to `wf.check-*`, so the steward's series for these gates
start fresh. A `baseline_source` that quotes an old snapshot key keeps the old
id, since that is what the snapshot holds. Each file's own `paths:` filter and
scope-step grep follow its new path. Paths in
scripts, tests, knip comments and the harness-sync guides follow too. The six
rows leave `pending` in `ci/workflow-names.yaml`.

Unchanged on purpose: every job, so every check name (`site-build`,
`harness-windows`, the witness jobs) reads as before. None is a required check.
`evals.yml` is left for its own batch, because its name is also an alarm issue
title and a red-budget rule.

A renamed file is a new workflow to GitHub: run history starts again.
