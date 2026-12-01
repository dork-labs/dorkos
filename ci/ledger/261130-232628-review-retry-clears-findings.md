---
id: 261130-232628
title: The review's second attempt starts with an empty Security findings folder
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's three follow-ups from #4774 (DOR-5189; the measured change is entry 261130-131142). The
decision step clears the findings folder before the second-credential attempt, so only the findings of
the attempt whose verdict is on the PR reach Security. test-review-classifier.sh pins the clear and the
first log's move, both after the `none` exit. The turn-cap comment now says 45 minutes, matching the
job timeout. Nothing measurable should move. Revert if a retried review's verdict ever arrives without
its findings.
