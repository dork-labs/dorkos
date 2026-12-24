---
id: 261224-120000
title: The daily snapshot records every hand re-run of a PR test run
kind: experiment
status: proposed
actor: agent
gates: []
prs: [6194]
hypothesis:
  metric: tracked.hand-reruns-pr-test
  baseline: 5
  baseline_source: 'Found by hand on 2026-12-24: #6138 run 51518853511, #6177 run 51513155209, #6190 run 51559804398, #6183 run 51537363371 (09:39Z) and #6183 run 51581705941 (13:16Z), each a pull_request test.yml run at attempt 2 triggered by doriancollier, not by github-actions[bot] (flake-rerun) or dorkos-merge-tail[bot] (queue-reentry).'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098. A measurement, not a gate: nothing blocks on it, and no gate, lane or trigger moves.
Agents are not supposed to re-run a PR's checks by hand (the pipeline's flake-rerun and
queue-reentry do that), but nothing showed when they did. Three did on 2026-12-24.

The collector now keeps a `hand_reruns` list on each snapshot: the `pull_request` runs of
`test.yml` created that day whose `run_attempt` is above 1 and whose `triggering_actor.login` is
neither `github-actions[bot]` nor `dorkos-merge-tail[bot]`. Each item is
`{pr, branch, run_id, attempt, actor, day}`, with `day` the UTC day the latest attempt started.
`pr` comes from the run's `pull_requests`; GitHub empties that once a PR merges, so for those the
collector makes one `commits/{sha}/pulls` read per head SHA (a few a day, under the existing
`pull-requests: read`). A failed read or a spent budget leaves `pr` null and the branch still
names it. Snapshots written before this have no `hand_reruns` field, and readers treat that as
unrecorded, not 0.

It undercounts, never overcounts: the runs list carries only the latest attempt's actor, so a hand
attempt followed by a pipeline attempt is hidden, and a run re-run after its creation day was
collected is not seen.

- Baseline: 3 hand re-runs of PR test runs on 2026-12-24, found by hand.
- Target: 0 a day once the AGENTS.md rule against hand re-runs is fixed.
- Evaluate on 2027-01-07, from the snapshots' `hand_reruns`.

Revert if an item turns out to be a pipeline re-run (an actor this misses), or the extra field
breaks a snapshot reader.
