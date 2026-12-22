---
id: 261222-044500
title: The CodeQL scan moves to the security- group
kind: hygiene
status: active
actor: agent
gates:
  - wf.security-codeql.analyze
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 7 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"): `codeql.yml` → `security-codeql.yml`, and its `name:`
from `codeql` to `security-codeql`.

Code scanning keeps alerts per category, and the default category is
`<workflow path>:<job>`. Every analysis so far is filed under
`.github/workflows/codeql.yml:analyze` (read from the code-scanning analyses
API on 2026-12-22). The analyze step now sets that string as its `category`,
so the open and dismissed alerts carry on under the new file instead of
closing and reopening under a new category.

Its name is also a lookup key: `scripts/main-red-alarm.sh` gives a red
scheduled run of it to Security through `SCHEDULE_OWNERS`, keyed by `name:`.
That row moves to `security-codeql`, and its fixture in
`scripts/test-main-red-alarm.sh` follows. A red streak now opens "main
schedule is red: security-codeql". No issue under the old title was open on
2026-12-22.

The gate id in `ci/gates.yaml` moves to `wf.security-codeql.analyze`, so the
steward's series for it starts fresh. Paths in `ci/config.yaml`, ci-steward
comments and the canary test, a `check-harness-windows.yml` comment and the
app-upgrade skill follow. The row leaves `pending` in
`ci/workflow-names.yaml`.

Unchanged on purpose: the job, which is not a required check, its schedule
and its permissions. A renamed file is a new workflow to GitHub: run history
starts again.
