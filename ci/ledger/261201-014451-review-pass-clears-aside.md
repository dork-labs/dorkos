---
id: 261201-014451
title: A retry's Security pass also discards the stopped first attempt's set-aside details
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

t2d's follow-up on #4839 (entry 261201-003814). The post step sent the set-aside first-attempt details
whenever the retry saved none, including after the retry's own pass. `review-gh.sh`'s pass branch now
removes `$fdir.first/findings.txt` and `head` too. Nothing measurable should move. Revert if a retry's
fail verdict ever reaches Security without details.
