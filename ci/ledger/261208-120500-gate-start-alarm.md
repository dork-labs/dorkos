---
id: 261208-120500
title: An hourly alarm names any workflow that failed to start, or a gate that never ran on a PR head
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.queue-required-workflows-on-label.rerun
prs: []
hypothesis:
  metric: tracked.gate-start-detect
  baseline: 7870
  baseline_source: 'security-review-initialize, required-workflows-on-label and dependabot-lockfile-repair ended in startup_failure on every pull_request_target run from Dec 2 22:45Z; the coordinator first traced it on Dec 8 about 09:55Z (ledger 261208-100255): 7870 minutes. No check went red: a run that never starts posts nothing.'
  target: 75
  after_days: 14
ratchet-release: []
field-changes: []
---

## What changed

`scripts/ci/gate-start-alarm.sh` reads GitHub (never writes) and prints one line per problem. Each check's window is
set so hourly ticks name a problem once, with no gap between ticks:

- any run that ended in `startup_failure`, created in the last 65 minutes (5 minutes of overlap for a late tick);
- any run still queued that was created 2 to 1 hours ago (ci-steward: three held main's `test` on Dec 7);
- an open, non-conflicting, same-repository PR into main whose head was pushed 75 to 15 minutes ago (push time from
  the branch's activity, else the commit date) with no started run of `security-gate`, `security-review-request`,
  `pr-gates`, `not-held` or `release-window`. `security-review-initialize` is left out: its `workflow_run` runs carry
  main's sha, not the PR's, and its own startup failures show in the first check. A conflicting PR gets no
  `pull_request` runs at all, which queue-reentry already reports.

A run's name is the `name:` line of whatever workflow ran, a fork's included, and these lines reach agents' turns, so
names and events keep only `[A-Za-z0-9._ -]`, at most 60 characters, and a run link prints only if it is this
repository's run page (Security, #5396). The schedule forwards the lines and never acts on them.

Exit 1 with lines, 0 when quiet, 2 when GitHub cannot be read (never "all clear"). An hourly DorkOS schedule runs it
and sends any lines to the PM and the engineering coordinator, with a one-line summary in #dorkos-backlog for
ci-steward's digest; ci-steward creates it after this merges. It runs on this Mac, not in Actions: Actions cannot post
to a DorkOS chat, a scheduled workflow here starts hours late (ledger 261206-030000), and a check inside GitHub's
event delivery goes blind when that delivery is what broke. Fixtures: `scripts/test-gate-start-alarm.sh`.

Until a fast-follow moves `dependabot-lockfile-repair` off `pull_request_target`, each Dependabot PR event adds one
expected `startup_failure` line.

Also: `required-workflows-on-label.yml`, which has not started since Dec 2, is deleted. Its `pull_request` twin
`required-workflows-on-label-pr.yml` (ledger 261206-020000) carries the same step, #5385's release-window skip
included, and is now the only copy. As ci-steward asked, the two entries that changed only the deleted file
(261201-181215, 261201-214938) are marked `reverted` with a pointer here rather than rewritten; 261208-055218, which
changed both files, drops the deleted id.

## Measure and exit

Target: every such episode reaches the PM within 75 minutes (one hourly tick plus the grace), over 14 days. Revert
or retune if it alarms on a head that did run its gates (a false "never ran"), or stays silent through a known
`startup_failure`.
