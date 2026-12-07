---
id: 261207-120000
title: When the release window lifts, armed PRs whose required checks are all green enter the merge queue
kind: incident-fix
status: proposed
actor: agent
gates: [wf.queue-reentry.sweep]
prs: []
hypothesis:
  metric: tracked.window-lift-stranded
  baseline: 7
  baseline_source: 'After 0.146.0 reached npm on Dec 5, seven armed, green pull requests (#5237, #5238, #5241, #5242, #5251, #5254, #5258) sat outside the merge queue until the PM turned auto-merge off and on by hand (DOR-5661).'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

## What changed

`scripts/release-window-enqueue.sh` sweeps every open pull request and calls `enqueuePullRequest` at its head when it
is armed (auto-merge on), outside the queue, into main, not a draft, not held, mergeable, and green on every context
in `ci/required-checks.json`. It runs as a second step of `queue-reentry.yml`, with the merge-tail app token that
workflow already mints (pull requests and contents write; no new permission or secret). `queue-reentry.yml` now also
runs when `release-window-refresh` finishes and when a `release-window` run passes, so the sweep follows the window
lifting: a release publishing (the refresh waits for npm, then re-runs the red `release-window` checks) or a person
clearing `MERGE_FREEZE` and dispatching the refresh.

"Green" moved to `.github/scripts/required-check-state.jq`, shared with `queue-reentry.sh`, so the two write paths
cannot disagree. It adds the #4054 rule to both: a check whose workflow has a newer run on the same head and event is
not green, because GitHub reads that newest run and reports the check expected when it has no result.

## Why it is needed

GitHub moves an armed pull request into the queue only when one of its required checks completes. While
`release-window` holds, a pull request can go green on everything else and wait; when the window lifts, nothing new
completes on its head, so nothing moves it. The refresh's re-run of `release-window` did not move the seven after
0.146.0 either.

## Why it is safe

It queues only what auto-merge already asked for, at the head that was checked (`expectedHeadOid`), and only when
every required check is green as the queue judges it. Held, red, pending, conflicting, unarmed and already queued pull
requests are left alone (fixtures: `scripts/test-release-window-enqueue.sh`). The queue's own merge-group checks,
`release-window` among them, still run before anything merges. A refusal prints GitHub's error and the pull
request's number, the sweep carries on, and the step goes red so someone reads it.

## Measure and exit

Read once per release: armed, CLEAN, green pull requests still outside the queue 10 minutes after the version reached
npm. Target 0 over the next 14 days of releases. If GitHub starts promoting them by itself (the sweep logs no
`ENQUEUED` line across several releases), remove the step.
