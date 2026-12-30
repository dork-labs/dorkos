---
id: 261230-131425
title: The better-sqlite3 build check comes back with 12.11.1
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Undoes 261229-121500. `better-sqlite3` 13 frees a prepared query only when the event loop gets a turn
(WiseLibs/better-sqlite3#1535), and 0.168.0's release test failed on memory and second start.

12.11.1 is built per Node or Electron version, so the wrong-build check, the repair after `pnpm install`,
their suite and the two turbo inputs return. `desktop-smoke`, `desktop-release` and the Windows packaging
jobs rebuild it for Electron again. The `old-linux` job goes: 12.11.1 has no glibc 2.34 floor.

No rate to target. Check: `cli-smoke-test` and `desktop-smoke` pass on the branch. It goes away again when
DorkOS moves to a `better-sqlite3` that frees queries without waiting for the event loop.
