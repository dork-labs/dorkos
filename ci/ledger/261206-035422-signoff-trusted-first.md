---
id: 261206-035422
title: A signed Security marker is found however many comments repeat its first line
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

Nothing measurable should move: hygiene. Revert if a release or PR is refused because a valid
marker fell outside the budget, or if the extra tries push the pr-gates or release-gate step's time
noticeably (read from their runs) by 2026-12-20.
