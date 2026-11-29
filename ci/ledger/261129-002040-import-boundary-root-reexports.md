---
id: 261129-002040
title: The services import checker refuses a composition root that re-exports a domain (C9b-1)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

A composition root's own imports make no edge (ledger `261126-013138`), so a
root that re-exported a domain let any file reach that domain through it at no
cost. C9a (DOR-5482) needed exactly that as a stopgap: `tool-security.ts` took
two domains through `core/self-description/dorkos-registry.ts`. C9b-1
(DOR-5483) removes it, and `scripts/import-boundary/check-import-boundary.ts`,
which runs in `pnpm ratchet` (pre-push and the required `typecheck` job), now
also fails a `root` finding: a composition root that exports a binding it
imported from `services/`, an `export … from` or an `export *` of one
(`rootReExports`, `checkRoots`). A root may still export what it builds itself
and the registry it composes. The rule is written in
`apps/server/eslint-rules/import-boundary.js`'s header; the checker's test has a
row for each form and one for the repo's roots.

Hypothesis: no file reaches a domain through a root again, and the check adds
under a second to the ratchet (it parses one file per root). Revert if a root
needs a re-export for a decided reason, recorded beside its entry.
