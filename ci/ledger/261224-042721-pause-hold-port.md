---
id: 261224-042721
title: The import rule names the computer's pause hold as a port (C17)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Step C17 of `specs/computer-side-starts-alone` moves the pause hold behind the computer face (§5.6). The hold, `session/turn-port/pause/hold-paused-turns.ts`, used to live in `mesh/pause/`. The runtime seam (`core/runtime-seam/decorate-runtime.ts`) wraps every runtime in it, Doe's Beat checks it, and the space's pause service tells it of a pause. Moving it renamed the seam's `core/runtime-seam -> mesh` import to `core/runtime-seam -> session`, which the baseline counts as one more `session` import. It imports only files of its own folder, `lib/logger` and types from `@dorkos/shared`, so it is a port, as `core/record-producer` became one in C13. It joins `PORTS` in `apps/server/eslint-rules/import-boundary.js`, for the architect to read.

Hypothesis: only which imports the rule counts changes, by those into this one file. No job, trigger, timing or required check moves, so no metric should. Revert, by removing the entry and moving the hold back behind a domain import, if the hold ever needs to import another domain.
