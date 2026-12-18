---
id: 261208-150000
title: Dependabot lockfile repair starts on workflow_run, since GitHub no longer starts pull_request_target here
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.ci-dependabot-lockfile-repair.find-pr
  - wf.ci-dependabot-lockfile-repair.repair-lockfile
  - wf.ci-dependabot-lockfile-repair-request.request
prs: []
hypothesis:
  metric: tracked.dependabot-repair-runs
  baseline: 0
  baseline_source: 'gh run list --event pull_request_target, Dec 8: every dependabot-lockfile-repair run since Dec 2 22:45Z ended in startup_failure (43 between Dec 6 02:05Z and Dec 8), the same GitHub policy as ledger 261208-100255.'
  target: 0.95
  after_days: 14
ratchet-release: []
field-changes: []
---

## What changed

`dependabot-lockfile-repair.yml` no longer starts on `pull_request_target`, which GitHub refuses on public repositories
since Dec 2, 2026 unless an Actions policy allows it (DorkOS keeps it off; ledger 261208-100255). It now starts on
`workflow_run` when the new `dependabot-lockfile-repair-request.yml` finishes. That file runs on `pull_request` with the
old types and paths, holds no permission, and does nothing.

`workflow_run` runs the default branch's copy, with its ref on main, so the `automation` environment (which holds the
merge-tail App key and deploys only main) is still reachable, as under `pull_request_target`. A new `find-pr` job, with no
secret, uses the event only to find the PR and reads it live: Dependabot's own PR, open, into main, from this
repository and the run's branch, still at the head the request ran on. The job `if:` also requires the run's `actor` and
`triggering_actor` to be `dependabot[bot]` and the head repository to be this one, the same two-sided gate as before
(DOR-4030). `repair-lockfile` needs it and runs only when it named a PR. The file gate, the pinned pnpm, the
resolver-only run and the App-token push are unchanged.

The guard test's last `pull_request_target` exemption is removed, so no workflow here starts on that event.

## Risk and proof

GitHub's docs restrict Dependabot-triggered `push`, `pull_request` and review events to Dependabot secrets and a
read-only token, and name no such rule for `workflow_run`. This repository already shows the secret reaching that exact
shape: queue-reentry runs 47606795827 (Dec 6) and 47774860351 (Dec 7) were `workflow_run` runs with actor
`dependabot[bot]`, started by a Dependabot `pull_request` run, in the `automation` environment, and their "Mint the
merge-tail app token" step succeeded. If it ever failed here, the App-token step fails loudly (no inert push); the
engineering lead takes the Dependabot-secret choice to Dorian with the failing run. The first Dependabot PR after merge
that changes a manifest or the lockfile is the live check.

A failed repair is a red run of this workflow (event `workflow_run`, branch main), not a check on the PR. And
`pull_request`, unlike `pull_request_target`, does not run on a PR with a merge conflict; Dependabot rebases such PRs,
which runs the repair again.

## Measure and exit

Target: 95% of such Dependabot heads reach the end of the repair job over 14 days, judged only once at least 5 such
heads have run (Dependabot manifest PRs are few: about 13 runs in the last 400 on its branches).
