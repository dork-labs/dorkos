---
id: 261225-133844
title: Security's path list covers the space side's half of a turn
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The computer side now reads the level record, the agent's level, the teammate meter and the marks
through one port (DOR-5158, C23b part 4). Security asked in its plan read for the files that decide
there: `packages/shared/src/space-turn-port.ts`, `core/runtime-seam/computer-space-turns.ts` and
`decorate-runtime.ts`, and `startup/runtimes/space-turn-wiring.ts`. The browser handoff's outside-turn
check stays listed at its new home, `startup/steps/permissions/local-browser-outside-turn.ts`. `packages/shared/src/account-projects.ts` joins them, beside
`account-eligibility.ts`, which reads it. The reviewed fixture and
`tools/security-approve/Policy.swift` gain the same entries, and `security-paths-check.test.mjs` a
match and a near-miss row for each. `services/runtimes/shared/policy/turn-chosen-mode.ts` was on both
lists by its folder and gains its own row. Nothing measurable should move; revert only if one of
these files moves.
