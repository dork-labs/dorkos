---
id: 261204-015755
title: api-lint fails each undocumented route on its own, with no baseline entry to park it
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4978 (under DOR-4977). Once every served route was documented or kept out on purpose, `undocumented-route` held `{}` in every group of `scripts/api-lint/baseline.json`. A per-group count still let `--init` or a hand edit park a new undocumented route as a number. The rule now has no baseline: each served route the document leaves out is its own blocking finding, like a kept-out problem, even with `--init` or `--update`; `--init` and `--update` never write the key, and a baseline that lists an entry under it cannot be read (exit 2). The pinned kept-out census is the ceiling on routes left out on purpose; there is no count beside it. No gate's retries, shards, timeout or required status change, so this is hygiene.

Hypothesis: no route ships undocumented again without a red `typecheck` naming it, and the step's time does not move (it reads the same two JSON files). Revert if routes start gaining `keptOut` to dodge documentation rather than because they are never a callable API.
