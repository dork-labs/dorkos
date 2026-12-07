---
id: 261207-065932
title: The server's typecheck script asks for its own 8 GB heap
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5052, item 10. `pnpm --filter @dorkos/server typecheck` ran out of memory at Node's default
heap, so every local run had to be prefixed by hand with
`NODE_OPTIONS=--max-old-space-size=8192`. The script now starts `tsc` through
`node --max-old-space-size=8192`, for both of its passes (the main tree and `tsconfig.spaces.json`).
A command-line flag works the same in every shell, Windows included, so no `cross-env`.

Hygiene: the `typecheck` job already sets `NODE_OPTIONS=--max-old-space-size=8192`, so CI's heap is
unchanged and the flag only repeats it. The one CI effect is a single turbo cache miss for the
server's typecheck, because its `package.json` changed. Revert by reverting the PR. Nothing to
measure; evaluate on 2026-12-21 that no run of `wf.typecheck.typecheck` failed on memory.
