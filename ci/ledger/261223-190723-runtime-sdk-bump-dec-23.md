---
id: 261223-190723
title: Runtime binary tests follow Codex 0.180.0 and Claude Agent SDK 0.3.357
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The runtime SDK bump (DOR-5769) edits the real-binary test rows so they match the new binaries: Codex's version pin and its in-process deny-glob walk, and Claude's new CLI. No job, gate or threshold changes, so nothing measurable should move. Revert if `codex-sandbox`, `codex-binary-macos` or `test-binary` go red on main after it merges.
