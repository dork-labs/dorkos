---
id: 261224-022332
title: DORKOS_DORKBOT passes through turbo
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5315 (D3 of send-to-an-agent) adds the `DORKOS_DORKBOT` env override. The env test from
DOR-5717 (#5820) requires every env schema name to be in `turbo.json` or excused, so it joins
`globalPassThroughEnv` beside the other `DORKOS_*` names. Nothing measurable should move: no task,
cache key or gate changes beyond one more passed-through name.

Revert if turbo cache hit rates drop on PRs that never set it (they shouldn't: it is a pass-through,
not a hash input).
