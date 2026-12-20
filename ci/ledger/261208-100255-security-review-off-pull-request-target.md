---
id: 261208-100255
title: security-review starts on workflow_run, since GitHub no longer starts pull_request_target here
kind: incident-fix
status: reverted
actor: agent
gates:
  - wf.security-review-initialize.initialize
  - wf.security-review-request.request
prs: []
hypothesis:
  metric: tracked.security-review-verdict-rate
  baseline: 0
  baseline_source: 'No PR head has had a security-review status written since Dec 2. gh run list --workflow security-review-initialize, Dec 8 09:55Z: all 797 pull_request_target runs from Dec 5 05:58Z ended in startup_failure, and none succeeded after Dec 2 22:38Z (run 46986943579); the first failure in the API window is Dec 3 00:42Z. The 203 merge_group runs all succeeded. The run page annotation: "GitHub restricts `pull_request_target` on public repositories by default. To allow the event trigger, configure an Actions policy." GitHub docs (securely-using-pull_request_target) date enforcement Dec 2, 2026. The workflow file was last changed Nov 29 (#4690).'
  target: 0.99
  after_days: 7
ratchet-release: []
field-changes: []
---

## What changed

`security-review-initialize.yml` no longer starts on `pull_request_target`, which GitHub has refused to start on
public repositories since Dec 2, 2026 unless an Actions policy allows it. Its PR job now starts two ways, both of
which run the default branch's copy:

- `workflow_run`, when `security-review-request.yml` finishes. That new workflow runs on the old trigger's PR events
  (`pull_request`, same types, into main), holds no permission and does nothing.
- `workflow_dispatch` with a PR number and its full head sha, only from main: judge a PR again with no push. A
  PR whose head is not that sha is not judged.

`.github/scripts/security-verdict-target.mjs` uses either event only to find the PR (on `workflow_run`, the
same-repo PR into main from the run's branch), reads it live through the API, and judges its head as it is now:
request runs finish out of order, so a late run for an old event must still judge the newest state. The verdict code
is unchanged. After writing, if the head has not moved, the job re-runs the head's newest `security-gate` run that did
not pass (waiting up to 2 minutes for one still running), since that run polls for the status for only about 90
seconds. `packages/ci-steward/src/__tests__/no-pull-request-target.test.ts` fails any new `pull_request_target`
workflow. Two stay exempt, with reasons, until a fast-follow: `dependabot-lockfile-repair.yml`, and
`required-workflows-on-label.yml`, whose `pull_request` twin (ledger 261206-020000) has done its work since Dec 6.

## Why it is safe

Both triggers run main's file and check out `refs/heads/main`, as before; the PR is read as data. The request
workflow is the PR's copy, but it decides nothing: deleting or breaking it leaves no verdict, so `security-gate` stays
red, and any workflow edit already needs `security-deep-reviewed`. A dispatch needs write access, which can already
push a workflow that posts a status: the residual #3426 names, unchanged. Fork PRs carry no PR in `workflow_run`, so
they are judged only by a dispatch. Before Dec 2 a fork PR on a security path got `failure` and a docs-only one got
"no security paths"; now neither gets a status unless dispatched, so a security-path fork PR still cannot pass
`security-gate`, and a docs-only one passes it through the gate's computed "no security paths" path, as before.

## Measure and exit

Target: 99% of same-repo PR heads into main get a `security-review` status within 10 minutes of their first
`security-review-request` run, over 7 days. Revert if the verdict is posted on the wrong head or the `security-gate`
re-run loops. If an Actions policy later allows `pull_request_target`, this stays: it needs no policy.

Retired 2026-12-19 with the workflow it changed (ledger 261219-225240): pr-gates is Security's only check.
