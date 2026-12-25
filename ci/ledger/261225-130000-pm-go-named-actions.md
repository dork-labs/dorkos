---
id: 261225-130000
title: The PM GO label ignores tiers in the table of named member checks
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The `capability-id-tier` case in `ci/pm-go-paths.json` (ledger 261223-200627) counts any added or removed
`tier: 'observe|act|destructive'` line in server source. `core/member-checks/named-actions.ts` gives each
named member check a tier in the same shape, but defines no capability, so a new check there got a
`pm-go-needed` label it did not need. The PM confirmed the false alarm and asked for this (Dec 25).

The case now excludes that one file. `exclude` skips the whole file, so a capability `id:` written there
would not count either. It has none today, and capabilities are defined elsewhere. Only the label workflow
reads the list on main today. When the release gate starts reading it, it gets the same rule.

Pinned in `scripts/test-pm-go-paths.sh`: a tier in that file is no hit; a capability tier changed in the
same PR still is; the file's neighbours still count; the excluded path still exists.

Evaluate Jan 8: no `pm-go-needed` label caused only by that file, and no capability defined in it.
