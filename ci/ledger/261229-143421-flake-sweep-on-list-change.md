---
id: 261229-143421
title: Listing a flaky test starts the flake sweep at once
kind: experiment
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
hypothesis:
  metric: tracked.flake-list-sweep-wait
  baseline: 260
  baseline_source: '#6479 listed AgentRequestCard.test.tsx and merged 2026-12-29 05:42Z; the next sweep of queue-flake-rerun.yml started at 10:02Z. #6451 was red on that test alone and got no re-run, so its owner merged main in instead.'
  target: 10
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098. A pull request that goes red on a flaky test **before** the test is listed gets no event
afterwards, so only the sweep can give it its one re-run. The sweep asks for every 30 minutes, but
its last eight scheduled runs (Dec 27 to 29) started 4 to 11 hours apart.

**The change:** `queue-flake-rerun.yml` also runs its sweep on a push to `main` that changes
`ci/known-flakes.txt` or `ci/known-job-flakes.txt`. The script, its rules, its limits and the
workflow's permissions stay the same: still one re-run per head, still main's copy of the lists. The
schedule stays as the backstop. Removing a line starts a sweep too, which only does what the next
scheduled one would have done.

No earlier ledger entry tried another trigger for the sweep (261224-001832 added the schedule).

**Read it** on Jan 12, 2027 from the workflow's runs. Lists change a few times a week at most, so
expect a small sample.

**Revert** if a push-started sweep re-runs a head twice or re-runs a run with an unlisted failure.
