---
id: 261128-212711
title: Release tag and publish run on CI's proof, not a QA GO ledger row
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

QA agents are retired, so nobody writes the QA GO ledger that `release:tag`,
`publish:cli`, `publish:cloud-api`, `publish:connector-providers` and
`release:dispatch` required (DOR-5050). Without a change, no release can be
tagged or published by the documented path.

The five steps now run `scripts/release-gate.sh` (the gate the daily release and
Release Publish already use) through `packages/cli/scripts/release-gate/ship-proof.ts`
and go on only at the exact line `SHIP`: the commit is on main and not reverted,
its own full `browser-test` and `test` runs on main are green, and every required
check passed on it in the merge queue. The gate's settings are pinned so a shell
variable cannot soften it. No workflow, required check or timing changes, so
nothing measurable should move: hygiene.

Revert if a release that the gate passed turns out to have shipped a commit with a
red full run or a failed required check (that would mean the gate reads GitHub
wrongly), or if the gate refuses a commit whose full run and queue checks are all
green.
