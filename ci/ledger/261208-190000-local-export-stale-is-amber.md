---
id: 261208-190000
title: A stopped local export is an amber trigger, not a collector failure that turns the daily run red
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The daily `ci-steward` run exits with the collector's health. Since Dec 2 one laptop's
`ci-local-export` has not run, and that alone (beside a ruleset drift) kept the cloud run red on
every scheduled run, Dec 3 to Dec 8 (runs 47659919374, 47870913916, 48106335837). Local checks
gate nothing since Nov 24 (principle 1), and a cloud workflow that a laptop can turn red is the
one-machine dependency principle 9 names. It also buries a real collector failure in a run that
is red anyway, and the red-main alarm's scheduled-streak issue (ledger 261208-154120) would stay
open for it.

`localExportHealth` now reports a stopped export (no clone fresh) as a health warning, never a
failure. Triage turns the newest day's into one amber trigger, `collector-health:local-export`,
which clears the day an export runs again. A real collector failure on the same days stays the red
`collector-health` trigger beside it. The warning for an old hostname while another clone exports
fresh is unchanged.

Pinned in `packages/ci-steward/src/__tests__/collect.test.ts` (stopped is a warning; the day stays
healthy) and `triggers.test.ts` (one amber trigger from the newest day; clears; red stays red).

Evaluate Dec 22: the daily run is red only for collector failures that need a fix in the cloud,
and a stopped export shows up as amber in the report.
