---
id: 261214-145430
title: ci/config.yaml names the fallback lock and points at the load gate
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The comment above `local.heavy_run_slots` still read as if it were the one
cap on heavy local runs. Since DOR-4209 most heavy runs, `pnpm heavy`
included, wait in DorkOS's load gate under `runtimes.loadGate`, and never read
these numbers. People called both "the heavy-run queue" and mixed up the two
sets of numbers (3 at once and a one-minute load of 24 here; 1 slot and a
five-minute load of 16 in the app).

Comment only: the block now opens by naming it the fallback lock, saying what
still uses it, and pointing at `contributing/concurrency-and-load.md`. No key,
value or script changes, so no gate timing or failure rate should move. The
same change rewords one comment in
`.agents/skills/creating-pull-requests/scripts/open-pr-cap.sh` and one line of
that skill ("lane" becomes "worker chat" and "chat"); no behaviour changes.
Revert if a reader of this file (`heavy-run-lock.sh` reads it with `sed`)
turns out to parse comments.
