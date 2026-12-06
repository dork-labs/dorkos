---
id: 261204-041124
title: 'The design-token baseline follows a file git renamed (DOR-5598)'
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`--base` held each baseline entry to the base's entry at the same path, so a renamed file looked new: its count was compared with zero and refused as raised, though nothing grew. DOR-5598 renames three client files that carry counts (`WifiSignInRequests`, `WifiSignInScreen`, `WifiTurnCapPill`). `scripts/design-tokens/compare.ts` now reads the files git records as renamed since the base (`git diff -M --name-status`) and, when this tree has no entry under the old name and the base none under the new one, holds the new name to the old count. It is the same rule the owner-checks gate uses. A rename at the same count passes; a rename that grows, or a count handed to a file git did not record as the rename, is still raised. No rule's pattern, fields or helpers change, so the rule guard's fingerprints stay put.

Nothing measurable should move: one `git diff` per `--base` run. Revert if the gate passes a raise it should refuse.
