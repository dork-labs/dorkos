---
id: 261206-020000
title: A pull_request twin re-runs the required workflows on a label change while pull_request_target cannot start
kind: incident-fix
status: proposed
actor: agent
gates: [wf.queue-required-workflows-on-label.rerun]
prs: []
hypothesis:
  metric: tracked.label-change-rerun-rate
  baseline: 0
  baseline_source: 'required-workflows-on-label.yml runs, gh run list: 33 success and 168 skipped from Dec 1 19:04Z to Dec 2 22:45:42Z, then startup_failure on every run from Dec 2 22:45:41Z (215 to Dec 4 03:59Z, the last 300 to Dec 6 01:32Z). No label change has re-run a gate on its own since. security-review-initialize and dependabot-lockfile-repair, the other pull_request_target workflows, fail the same way; workflows on pull_request, push, schedule and workflow_run start normally. The file is unchanged since Dec 1 (#4939) and actionlint passes; the API gives no reason (0 jobs, 0 check runs).'
  target: 0.95
  after_days: 7
ratchet-release: []
field-changes: []
---

## What changed

`.github/workflows/required-workflows-on-label-pr.yml` is a copy of `required-workflows-on-label.yml` whose only
differences are the trigger (`pull_request` labeled/unlabeled instead of `pull_request_target`) and its concurrency
group (`required-workflows-on-label-pr-<number>`, so the two never cancel each other). The step, the fixed label list,
the fixed workflow-id set read from main's `required-workflow-runs.jq` through the API, and every "re-run nothing"
path are the same text. `scripts/test-required-workflows-on-label.sh` now runs all its rows on both files.

## Why it is safe

A re-run makes pr-gates, not-held and release-window decide again from the ruleset's copy on main, so a re-run can
never pass a gate; doubt re-runs nothing, leaving a held pull request held. On `pull_request` the branch's own copy
runs, so a branch could edit it, but any branch can already add a workflow asking `actions: write` on its own pull
request; the worst an edited copy does is not re-run its own gates. A fork gets a read-only token and falls back to
a manual re-run, as now. Why not a scheduled sweep: ledger 261201-184455 measured this repo's every-10-minute crons
starting only every 8-10 hours on Dec 1.

## Measure and exit

Metric: the share of watched-label changes (hold, requeue-ok, security-reviewed) on open same-repo pull requests
followed within 15 minutes by a re-run of that head's not-held or pr-gates run, read by hand from the runs and the
pull requests' timelines. Target 95% over 7 days. Remove this file once `pull_request_target` starts again and the
original re-runs on its own; until then both run, and a doubled re-run costs one run.

Dec 8, 2026: the twin is now permanent. The original is deleted instead (ledger 261208-120500), because DorkOS keeps `pull_request_target` off.
