---
id: 270101-222014
title: The server build gets a 6 GB heap, set in its own script
kind: hygiene
status: proposed
actor: agent
gates: [wf.browser-test.browser-smoke, wf.desktop-smoke.packaged-runtime]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098. On Jan 1, 2027 `browser-smoke (4/4)` in #6708's merge queue build (job 164749770994) died in
`@dorkos/server#build` with "Ineffective mark-compacts near heap limit". The heap was 3.8 GB after a
full collection, against Node's default of about 4 GB on that runner. #6708 was ejected.

It is the only heap crash in 84 failed `browser-test`, `desktop-smoke`, `credential-free-build` and
`typecheck` jobs since Dec 29, so the build has only just reached the limit. It will keep growing:
261011-050222 measured the server's types at 4.4 GB for `typecheck` in October.

**The change:** `apps/server`'s `build` script passes `--max-old-space-size=6144` to `tsc`, as its
`typecheck` script already does with 8192. A flag beats `NODE_OPTIONS`, so this also covers the
workflows that set 4096 (261002-161720) without editing them.

**Not measured:** the build's real peak with room to spare. No metric counts heap crashes, and one in
639 decided queue shards is too few to set a target on.

**Read it** on Jan 15, 2027: no heap crash in `@dorkos/server#build`, and the `desktop-smoke` job's
duration. **Revisit** if desktop builds slow down: macOS runners have 7 GB, and the client builds
beside the server. A second crash means the server's types need splitting, not a higher number.
