---
id: 261221-191443
title: The release confirms each dispatched run by event and branch, and its wake sources stay ones no outsider can start
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.due
  - wf.daily-release.advance
prs: []
hypothesis:
  metric: tracked.release-hand-dispatches
  baseline: 3
  baseline_source: 'v0.158.0 (Dec 21 2026): `gh run list -w daily-release.yml -e workflow_dispatch` shows three hand dispatches between the cut and the back-merge (runs 50702497021, 50703805946, 50705777558, 00:41Z to 01:11Z). This change aims only to add none: the stricter confirm must not fail a real dispatch.'
  target: 3
  after_days: 14
ratchet-release: []
field-changes: []
---

Two hardening items Security asked for (Dec 21), both checked by the fixtures in
`scripts/test-daily-release.sh`. No release step changes what it does when the
run it started is the one GitHub shows.

- The dispatch step confirms a run by id only when `repos/<repo>/actions/runs/<id>`
  reads back with the dispatched workflow's path, `event` `workflow_dispatch`, and
  `head_branch` the ref the dispatch named: `v<X.Y.Z>` for the native artifact
  build, `main` for the rest. A mismatch fails the step at once, as a wrong path
  already did, and the next wake reads the state again. The three fields come back
  in one read, `|` between them, so an empty field never shifts the next.
- The fixtures read every workflow in daily-release's `workflow_run` list, and
  every workflow that wakes one of those in turn, and fail if any can start from
  anything but a schedule, a dispatch, a push or such a workflow_run. Today all
  eleven pass: none runs for a pull request. CLI Smoke Test runs on a push to
  main and on dispatch (not on pull requests since DOR-5130); release-watch and
  review-redispatch also wake on Release Publish and CLI Smoke Test, both already
  sources. The trust step's refusal of a pull request, comment, issue, fork or
  star run is pinned case by case.

Measure: hand dispatches per release over the next 14 days stay at or under the
baseline, and no dispatch-step failure names a run that was the dispatched one.

Revert the confirm if GitHub reports a real dispatched run with another `event`
or `head_branch` (for example a ref spelled `refs/tags/...`), which the step
would then refuse every time.
