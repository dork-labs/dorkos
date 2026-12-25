---
id: 261225-190000
title: A cloud review that hits its time limit is asked for again
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

GitHub ends a job that hits its time limit as `cancelled`, the same word it uses for a run that a newer
one replaced or a person stopped. review-redispatch ignores cancelled runs, so a review that timed out was
never asked for again and `pr-gates` stayed red. On Dec 25 a checkout step hung and the review job died at
45 minutes (run 51820349081). The same happened on Nov 16 (run 43942914785).

Only a timeout leaves a failure annotation saying "The job has exceeded the maximum execution time of …".
review-redispatch now reads that annotation on a head's cancelled review runs, five at most, and counts a
match as the failed attempt it is. The usual backoff, attempt ceiling and opt-outs then apply. Every other
cancelled run is still ignored. One that cannot be read is ignored too, and counted in the summary.

Not done: a short limit on the review's own checkout step. It would show the hang sooner, but it edits
claude-code-review.yml, and open pull requests behind such an edit must merge main before the cloud can
review them.

Pinned in `scripts/test-should-redispatch-review.sh`, which runs the workflow's own block. Replayed
read-only on real runs: both timeouts are retried, and a hand-cancelled one (46786548194) is not.

Too rare to set a rate target: two timeouts in the last 30 cancelled runs. Evaluate Jan 8: any review that
timed out was asked for again, and no replaced or hand-cancelled review was. Revert if one was.
