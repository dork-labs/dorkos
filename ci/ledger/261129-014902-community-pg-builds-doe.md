---
id: 261129-014902
title: community-pg builds @dorkos/doe before its tests
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Since #4591, the space image test in `community-pg` bundles the server's request
chain, which now reaches `services/runtimes/doe/mcp.ts` and its `@dorkos/doe`
import. The job never built that package, so esbuild could not read
`packages/doe/dist/index.js` and main's `test` run went red on push at 725af4ef21
and 7dd185500b. The job runs only on main, so no pull request or queue build saw it.

The job now builds `@dorkos/doe` with the other packages it builds by hand. It
has no workspace dependencies and builds in seconds. Nothing else changes, so
nothing measurable should move: hygiene.

Revert if `community-pg` is still red on `Cannot read file ... packages/doe/dist`
after this lands, or if the job's build step grows by more than a minute.
