---
id: 261206-035422
title: Security's sign-offs are found however many comments repeat a marker, and cover release-branch picks
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-publish.gate
  - wf.daily-release.plan
  - wf.pr-gates.pr-gates
prs: []
ratchet-release: []
field-changes: []
---

Follow-up to 261206-033947 (#5304), from Security's review of it (Should S1). Security's sign-off
readers tried only the 20 newest comments carrying a marker's first line, so a valid marker could go
untried and the gate refused. `ci/security/signoff.sh` now tries comments from OWNER, MEMBER and
COLLABORATOR associations first, then the rest, newest first within each group, up to a byte budget
(`SIGNOFF_MAX_BYTES`, 256 KiB of bodies) and 200 tries. pr-gates' review marker and release-gate's
CHECKED and RELEASE-OK all read through it, and both scripts fetch each comment's
`author_association`. The signature is still the only proof; who posted a marker never makes it
valid.

Second part, Security's requirement of Dec 6: a release branch may carry clean cherry-picks of main
commits merged after P, which rule 4's range (previous release, P] did not cover. Release Publish's
`gate` now passes the proven tip to `scripts/release-gate.sh facts`. Each commit in P..tip that is
not the release commit must carry exactly one `(cherry picked from commit <sha>)` line, and its
source, the squash on main of a PR merged into main, gets rule 4's checks: reviewed at its merged
head, and CHECKED for the source squash when it carried conditions. A RELEASE-OK covers only the
merges since the previous release, never the picks (Security's Should S2 on #5305): they are
checked whether or not one exists. The cut passes no tip and is unchanged.

Nothing measurable should move: hygiene. Revert if a release or PR is refused because a valid
marker fell outside the budget, or if the extra tries push the pr-gates or release-gate step's time
noticeably (read from their runs) by 2026-12-20.
