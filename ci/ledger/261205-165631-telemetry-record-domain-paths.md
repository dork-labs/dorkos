---
id: 261205-165631
title: Gate paths follow the telemetry and record domain moves (DOR-4929)
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4929 moves `services/audit/` and `services/activity/` under
`services/record/`, and `services/observability/`, `services/core/telemetry/`
and the core reporters under `services/telemetry/`. The gates that name those
folders follow them, so each keeps covering the same files:

- The security path pattern's audit entry is now `services/record/audit/`, in
  all three homes (`security-gate.yml`, the fixture, `Policy.swift`).
  `record/activity/` stays out, as `activity/` was.
- The vocab gate's comment names the new deep-health folder; no rule changes.
- The turn-port ratchet's `--base` carries a renamed file's entry, as
  max-lines and owner-checks already do, so a pure folder move does not read
  as "added by hand". A real raise past the old entry still fails (new test).
- The import boundary's `moves.mjs` accepts a one-file move entry
  (`core/x.ts`), so the reporters' move relabels instead of adding pairs.

No required check, deadline, shard, retry or coverage rule changes. Nothing
measurable should move. Revert by reverting the PR.

Retired gate ids dropped 2026-12-19 (ledger 261219-225240): wf.security-gate.security-gate; the label-era workflow is gone, its change lives on in .github/scripts/fixtures/ (the Security path lists).
