---
id: 261211-165252
title: The release gate needs QA's GO for the exact P, and the daily tag waits for the gate
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

0.148.0 and 0.149.0 shipped before QA had checked the exact commit they shipped
(P). The gate never read QA at all, and the daily `tag` step tagged without
asking the gate (DOR-5689).

`scripts/release-gate.sh` (run by `release:tag`, the publish steps, Release
Publish's `gate` job and the daily cut) now refuses unless QA's GO line, from
the repo's owner, a member or a collaborator, on one of the 10 newest
`release-ok` issues, names this version and P's full SHA. Security's part is
unchanged and still has two proofs: its signed RELEASE-OK for this version and
full P, or the gate's own read of every merge since the previous release. A
RELEASE-OK now also carries the version and P it named into the facts, and
decide checks both. A refusal names what is missing and the full P.

The GO is checked last, so a refusal for it alone means every other rule held.
The daily cut picks P before QA can check it, so it still cuts on that one
refusal (a fixture pins the order); the daily `tag` step now asks the whole
gate, with the release branch's tip, and waits until it says SHIP. No required
check, trigger or timing changes, so nothing measurable should move: hygiene.

Revert if a release the gate passed had no QA GO naming its exact version and
P (the gate reads the issues wrongly), or if the gate refuses a release whose
GO names its exact version and P and whose Security proof holds.
