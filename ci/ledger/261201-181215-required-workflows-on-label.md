---
id: 261201-181215
title: A label change re-runs the required workflows' runs on the pull request's head
kind: incident-fix
status: reverted
actor: agent
gates: [wf.required-workflows-on-label.rerun]
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: 'Dec 1 2026, org ruleset 28474099 active from 17:30Z: removing hold from #4886 (about 18:1xZ) started no new not-held run (the only one on its head, 46684532346, was from 15:53 and failed on hold); it needed a REST re-run by hand. The ruleset copies do not run on labeled or unlabeled, so a Security sign-off label would not re-run pr-gates either.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

On `labeled` and `unlabeled` for hold, requeue-ok or security-reviewed (an exact list), main's copy of
the workflow (`pull_request_target`, actions: write only, no checkout, no secret) re-runs through REST the
latest completed run of each id in main's required-workflow-runs.jq on the pull request's head. Ids with a
run in progress are left alone. Any doubt re-runs nothing. Revert if a label change ever re-runs a run
outside the fixed set.

Retired Dec 8, 2026: `required-workflows-on-label.yml` is deleted (it has not started since Dec 2). Its `pull_request` twin `required-workflows-on-label-pr.yml` carries the same step; see ledger 261208-120500.
