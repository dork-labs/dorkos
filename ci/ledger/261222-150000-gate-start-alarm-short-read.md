---
id: 261222-150000
title: The gate-start alarm reads a head twice before it says "never ran", and a cut-off run list is exit 2
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

At 14:17Z on Dec 22 the alarm (ledger 261208-120500) printed
`never ran: #5982 at 2c622ff has no run of pr-gates, not-held, release-window`. All three had
started on that head at 13:34Z, 43 minutes earlier, and the call returned no error: GitHub's
runs-by-sha list came back short with a success status, so the script took it at its word.
Earlier the same day two ticks exited 2 on TLS handshake timeouts, so GitHub's API was unsteady.

Now a head that seems to miss a gate is read again after `RECHECK_SEC` (30 s), by sha and by its
branch's newest `pull_request` runs, and a gate any read saw counts: a run that started cannot
un-start. A runs-by-sha list shorter than its own `total_count` fails the read, so the tick exits 2
("could not read"), never "never ran". A failed call already exited 2. The heal check uses the
same reads.

Pinned in `scripts/test-gate-start-alarm.sh`: an empty first read followed by a full one names
nothing; empty sha reads with a branch read that sees every gate names nothing; a branch read
with gates only on another sha still names the head; a list shorter than its total_count exits 2
without a `never ran` line; a broken branch recheck exits 2.

Evaluate Jan 5: no `never ran` line in the hourly alarm is contradicted by runs that started on
that head before the tick, and no real missing gate went unreported (compare with the
startup_failure lines and the PRs' check lists).
