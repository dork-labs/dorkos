---
id: 261226-224724
title: A stalled checkout is dropped after 60 seconds and tried again
kind: hygiene
status: proposed
actor: agent
gates:
  [
    wf.lint.lint,
    wf.typecheck.typecheck,
    wf.test.test-shard,
    wf.scripts-test.fixtures,
    wf.scripts-test.harness,
  ]
prs: []
ratchet-release: []
field-changes: []
---

About 1 checkout in 120 hangs for 3 to 10 minutes inside `git fetch`. Measured on `test.yml` and
`scripts-test.yml` from 02:27Z to about 21:00Z on 2026-12-26, latest attempts only: 256 runs, 1,892 checkouts.
Normal is p50 14 s, p95 18 s, p99 29 s. 16 took 176 to 572 s, and none fell between 37 and 176 s. 15 of those
16 jobs still passed. The other, `fixtures` on #6339 (job 160784744771), hit its 20-minute limit and put the
pull request out of the merge queue. `lint` on #6331 (job 160673653262) hit its limit the same way.
261226-021451 re-runs a test shard after the fact and named this as its follow-up.

The 11 workflows behind the required checks now set `GIT_HTTP_LOW_SPEED_LIMIT=500000` and
`GIT_HTTP_LOW_SPEED_TIME=60` in their top-level `env:`. git drops a download that stays under 500 KB/s for 60
seconds. `actions/checkout@v7` hands its environment to git and tries a failed fetch three times, 10 to 20
seconds apart (read in its source), so no second checkout step is needed.

Why 500 KB/s: the fetch is about 154 MB, so anything slower for good would take over 5 minutes. The logs do not
show whether a stall is silent or a trickle, and this catches both. Tried against a local server that went
silent and one that sent 200 bytes a second, with an 8-second limit: git gave up at 8 seconds on each. Not
tried: a real stall on a GitHub runner, or the retry after one.

The cost: if GitHub is slow for everyone, a checkout that would have finished late now fails after three tries.
The settings also reach any other `git` call over HTTPS in those jobs.

Not covered: the review workflow (261225-190000 says why), the gates that read only main's scripts, and every
release workflow.

Target: no checkout over 300 seconds in these workflows, from about 1 in 120 over 176. Evaluate Jan 9 with the
same measurement. Revert if checkouts fail with "Operation too slow" on all three tries more than twice in a
week. Pinned in `packages/ci-steward/src/__tests__/checkout-stall.test.ts`.
