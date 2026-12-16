---
id: 261216-040637
title: The daily release's QA GO issue lists the changes that also need the PM's GO
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

PM ruling, Dec 16, effective when the daily-release hold lifts: a routine daily
release ships on QA's GO at the exact P plus the gate's SHIP, with no PM go per
release. The PM's own GO naming P is still needed for a database or config
migration, a permission, trust or auth change, a breaking or removed user
feature, a default flipped, or a public claim (pricing, sharing, privacy).

The gate cannot tell those apart, so QA is the check: the `QA GO needed` issue
that `qa-ask` opens now lists the five cases, and QA holds its GO until the PM's
go when the range has one. The issue body still never holds the GO line. The
policy is written into `/system-release` and `contributing/ci.md`.

No check, trigger or timing changes: hygiene. Revert if the list confuses QA
into holding routine releases, or the PM changes the ruling.
