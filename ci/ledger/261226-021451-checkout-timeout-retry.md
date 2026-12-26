---
id: 261226-021451
title: A test shard that ran out of time behind a slow checkout gets one automatic retry
kind: hygiene
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
ratchet-release: []
field-changes: []
---

On #6258 (run 51872268428, 2026-12-26 UTC) the checkout step of `test-shard (4/6)` took 548 seconds. It
normally takes 5 to 18. The shard then hit its 45-minute limit, GitHub ended it as `cancelled`, the `test`
fan-in failed over it, and the run itself was called `cancelled`. `scripts/flake-rerun.sh` answered
`SKIP not-failed`, and its workflow wakes only on `failure`, so the pull request stayed red.

This is the third slow or hung checkout in two days, after run 51770003351 and review run 51820349081
(261225-190000 covers reviews).

flake-rerun now also re-runs a shard when it is the only cancelled job, nothing failed but the fan-in at
"Require all shards green", GitHub left its "The job has exceeded the maximum execution time of …"
annotation on it, and its checkout took at least 180 seconds. It re-runs that one job, and GitHub re-runs
the fan-in that depends on it. The limits are the same: first attempt only, once per head across the event
and the sweep, the same caps. The sweep now looks at cancelled runs too.

A shard that timed out after a normal checkout stays red, because its tests may really be slow or hung. So
does a replaced or hand-cancelled run, and anything that cannot be read.

Not done: a time limit plus a second try on the checkout step itself. That would save the 45 minutes, and
is the follow-up if this happens again.

Pinned in `scripts/test-flake-rerun.sh`. A dry run over run 51872268428 answers
`RERUN checkout-timeout`.

Too rare to set a rate target. Evaluate Jan 8: every shard that timed out behind a slow checkout was re-run
once, and no replaced, hand-cancelled or normally checked-out shard was. Revert if one was.
