---
id: 261129-092237
title: pnpm heavy hands the command its caller's NODE_PATH, not pnpm's tsx shim's
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5530. `scripts/heavy-run-lock.sh` takes a `--job`'s turn in the app's line through
`scripts/load-gate/turn.ts`, started with `node_modules/.bin/tsx`. That is pnpm's shim, which
exports `NODE_PATH` as the checkout's node_modules, and the helper hands its environment on to
the command. So every `pnpm heavy` command saw a `NODE_PATH` its caller never had. That
reddened dorkos-cloud's conformance test, and it could let a test for a missing dependency pass
(cause confirmed by ops, Nov 29).

The lock now records whether the caller had `NODE_PATH`, and its value, before the tsx call,
and puts back exactly that (unset included) before it runs the command. Two
`scripts/test-load-gate-turn.sh` cases (caller unset, caller set) are red on the old script
(the command saw the shim's path) and green now. No gate is added and no required check
changes: hygiene.

Baseline: a `pnpm heavy` command saw pnpm's tsx `NODE_PATH` on every run that took the line.
Target: it sees its caller's exactly. The workaround `pnpm heavy env -u NODE_PATH <command>` is no
longer needed.
Evaluate: Dec 3, over the `pnpm heavy` runs since this merged.

Revert if a `pnpm heavy` command that worked before fails to resolve a module it found through
the shim's path (fix that command's own dependencies instead, where possible).
