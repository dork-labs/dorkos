---
id: 261212-072836
title: The knip cleanup drops unused exports and tags test-only ones in packages/ci-steward
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Part of getting production knip back to its baseline (DOR-4629). In `packages/ci-steward/src/`, exports only their own file uses lose `export`, exports only their own tests import carry `@internal Exported for testing.`, and `known-failures.ts` stops re-exporting `readKnownList` and `KnownEntry`, which nothing read through it. No value, string or control flow changes, so nothing measurable moves. Revert only if a steward command stops finding a symbol it imports.
