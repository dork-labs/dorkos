---
id: 261218-044500
title: Three workflows take their file stem as their name
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 1 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"): `name:` only, no file moves, so no gate id, ledger entry or
run history changes.

- `codex-binary-macos.yml`: `Codex binary (macOS)` → `codex-binary-macos`. Its
  listeners in `after-merge-alert.yml` and `main-red-alarm.yml`, the
  `WORKFLOWS` row in `scripts/main-red-alarm.sh` and its test fixture move with
  it.
- `desktop-renderer.yml`: `Desktop Renderer` → `desktop-renderer`. Nothing
  listens to it.
- `desktop-smoke.yml`: `Desktop Smoke` → `desktop-smoke`. Its listeners in
  `after-merge-alert.yml` and `auto-revert.yml` move with it.

Their three rows leave the `pending` list in `ci/workflow-names.yaml`. The
census proves every listener still names a real workflow. Required check names
come from jobs, so none changes. No open issue carried an old name on
2026-12-18.

`release-publish.yml`, the fourth name-only rename in the plan, waits: its name
is matched inside `release-watch.yml` and the release scripts, so it lands with
the release batch.
