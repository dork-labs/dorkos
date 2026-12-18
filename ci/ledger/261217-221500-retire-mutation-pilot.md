---
id: 261217-221500
title: Remove the Mutation Pilot workflow and Stryker
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`mutation-pilot.yml` (ledger 261113-002643, DOR-4186) was a `workflow_dispatch`
run of Stryker over `packages/shared`. It never ran, and nothing starts it.
Dorian approved removing it on 2026-12-17.

Removed: the workflow, `.github/scripts/mutation-pilot/summary.mjs`, its gate
`wf.mutation-pilot.shared`, `packages/shared/stryker.config.json`, the two
Stryker dev dependencies of `@dorkos/shared` (and their lockfile entries), and
the `.gitignore` lines for Stryker's sandbox and report folders. Ledger
261113-002643 is now `reverted`.

Nothing required or scheduled changes. Every install gets a little smaller.
