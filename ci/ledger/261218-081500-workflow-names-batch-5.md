---
id: 261218-081500
title: The Windows packaging dry run moves to the desktop- group
kind: hygiene
status: active
actor: agent
gates:
  - wf.desktop-windows-package-dry-run.package
  - wf.desktop-windows-package-dry-run.alert
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 5 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"): `windows-package-dry-run.yml` →
`desktop-windows-package-dry-run.yml`, and its `name:` from "Windows packaging
dry run" to `desktop-windows-package-dry-run`.

Its gate ids, ledger 261211-201916 and `ci/metrics.yaml` text move with it, so
the steward's series for its two gates start fresh. `main-red-alarm.sh` leaves
it out by file (`SELF_ALERTING`), so that line and its fixture follow the new
path. Its own `paths:` filter follows too. The row leaves `pending` in
`ci/workflow-names.yaml`.

Unchanged on purpose: the issue it opens on a red run is still titled "Windows
packaging dry run is red", which it finds by that title, so an open one is
picked up as before. No job changes, and it reports no required check. A renamed
file is a new workflow to GitHub: run history starts again.
