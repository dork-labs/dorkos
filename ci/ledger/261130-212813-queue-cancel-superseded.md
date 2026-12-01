---
id: 261130-212813
title: Merge-queue builds GitHub has thrown away are cancelled instead of run to the end
kind: experiment
status: proposed
actor: agent
gates: [wf.queue-supersede.sweep]
prs: []
hypothesis:
  metric: tracked.dead-queue-builds
  baseline: 0.17
  baseline_source: 'Fable queue analysis of Nov 24-30 (ci-steward docs/analysis/qsim-261130): 1 of 746 merge_group runs was ever cancelled; about 17% of queue builds (67 behind a failed entry, 62 green but discarded) ran to completion for nothing, at about 232 runner-minutes each. Spot check of the last 100 test.yml queue runs (Nov 29 12:51Z to Nov 30 20:27Z): 29 were replaced by a newer build of the same PR, 16 of them still running when replaced, for 153 wall-minutes after it; 1 cancelled.'
  target: 0.03
  after_days: 7
ratchet-release: []
field-changes: []
---

DOR-5579, step 1 of the thin-gates plan. Each queue build runs on its own branch,
`gh-readonly-queue/main/pr-<n>-<parent sha>`. When an entry ahead fails or leaves, or a PR is
re-queued, GitHub deletes or re-points that branch and starts new builds, but the old runs carried on:
test.yml, browser-test.yml and typecheck.yml key their concurrency on `github.ref`, which is unique per
build, and cancel only `pull_request` runs. Where a re-queue reuses the ref name (same PR, same parent),
the live build even waited in the dead one's concurrency group: #4774 on Nov 30 waited 16 minutes.

A concurrency key cannot fix it. `merge_group` has only `checks_requested`, a workflow-level
concurrency expression sees only `github`, `inputs` and `vars` and has no string function to cut the PR
number out of the ref, and a per-PR job-level key would touch every heavy job and matrix leg and still
miss a dequeue that starts no new build for that PR.

So `queue-supersede.yml` runs from main (`workflow_run` on changelog-fragment-check, about 45 s into
every queue build) with `actions: write`, and `scripts/queue-supersede.sh sweep` cancels a test,
browser-test or typecheck `merge_group` run only when no branch points at its commit (listed after the
runs, then read again on its own), the commit is not on main (a merged build also loses its branch),
and the run is at least two minutes old. Every doubt keeps the run, and the workflow stays green. A
cancelled run's checks sit on a commit no live queue branch points at, so they cannot count for, or
against, anything live. `pull_request`, `push` and the canary are untouched (pinned in
`scripts/test-queue-supersede.sh`). The script joins Security's path list, like queue-repeat-guard and
queue-reentry.

Not covered: a build thrown away with no new build after it (the last entry leaves the queue) is swept
only at the next queue build.

Baseline: about 17% of queue builds ran on after they stopped mattering; 1 of 746 queue runs cancelled.
Target: under 3% of queue builds run on for more than 5 minutes after being thrown away, over 7 days.
Evaluate: Dec 7, from the Actions runs API (`tracked.dead-queue-builds`), with the sweep's step
summaries for what it cancelled and kept.

Revert if any live queue entry is ejected because its own run was cancelled.
