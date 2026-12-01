---
id: 261201-134200
title: Runs of pr-gates, not-held and release-window are found by workflow id, the ruleset's copy included
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.security-verdict.security-verdict
  - wf.release-window-refresh.refresh
  - wf.queue-reentry.sweep
  - wf.release-publish.gate
  - wf.pr-gates.pr-gates
prs: []
hypothesis:
  metric: gate.wf.pr-gates.pr-gates.failure_rate@pull_request
  baseline: 0.049
  baseline_source: 'The 1,000 newest pull_request runs of the repository copy of pr-gates created Nov 27-30 2026 (actions/workflows/pr-gates.yml/runs): 49 failure, 951 success. Organization ruleset 28474099 was off.'
  target: 0.05
  after_days: 14
ratchet-release: []
field-changes: []
---

Found Dec 1. Organization ruleset 28474099 ("Require workflows to pass") required pr-gates.yml,
not-held.yml and release-window.yml from main. Even in evaluate mode, GitHub then ran the ruleset's
own copy of each on pull requests and merge groups, under a different workflow id (same name, same
path, this repository), and the repository's own copy stopped running there. security-verdict.yml
listed `actions/workflows/pr-gates.yml/runs`, saw only the repository's copy, and re-ran nothing, so
PRs stayed red after a passing verdict. The ruleset is off again.

`.github/scripts/required-workflow-runs.jq` now holds both ids of each workflow, in one place, and
the helpers that use them. Re-runs act on either copy by workflow id: security-verdict.yml lists the
head's runs (`actions/runs?head_sha=`), and release-window-refresh.yml does the same per open head,
with `release-window-check.sh rerun-list` taking each copy's latest run on its own. Decisions count a
run by workflow id, never by name alone, and take the ruleset copy's runs when there are any, else the
repository copy's: release-gate.sh's merge-queue rule (it reads main's module and the queue runs on
P), and queue-reentry.sh's required-check state (the GraphQL rollup now carries each check run's
workflow id).

Pinned in `scripts/test-required-workflow-runs.sh` (the ids, each helper, and that the workflows load
the module and no script lists these runs by workflow file), `test-release-window-check.sh`,
`test-release-gate.sh` and `test-queue-reentry.sh`.

Evaluate Dec 15, and again after the ruleset is next turned on: pr-gates' pull_request failure rate
does not rise above 5%, and no PR stays red on pr-gates after a passing verdict. If the ruleset is
re-created, its copies get new ids; until the module is updated, decisions refuse (no counted run)
rather than pass. Revert if a decision refuses where both copies' runs are green.
