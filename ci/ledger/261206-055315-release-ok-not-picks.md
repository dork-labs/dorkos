---
id: 261206-055315
title: A RELEASE-OK never stands in for the Security checks on a release's cherry-picks
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-publish.gate
  - wf.daily-release.plan
prs: []
ratchet-release: []
field-changes: []
---

Follow-up to 261206-035422, from Security's review of #5305 (Dec 6). `release-gate.sh` rule 4
stopped reading as soon as it found a matching RELEASE-OK, before it read the cherry-picks after P,
so a pick added to the branch after Security signed was never checked. Now a RELEASE-OK covers only
the merges in (previous P, P]. Every pick after P still needs its source PR reviewed at its merged
head, and a CHECKED for the source squash when it carried conditions. A refusal that names a pick says
a RELEASE-OK never covers it.

Hygiene: it only adds refusals, and no release so far has carried a pick. Fixtures are in
`scripts/test-release-gate.sh` (215 rows). Revert by reverting the PR. Nothing to measure beyond
rule 4's own entry; evaluate with it on 2026-12-20.
