---
id: 261218-004935
title: fixtures gets a 20-minute limit, so it stops being cut off at 10
kind: incident-fix
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
hypothesis:
  metric: gate.wf.scripts-test.fixtures.ejections_caused
  slo: headroom
  baseline: 4
  baseline_source: 'Hand sample of scripts-test.yml runs 2026-12-16 15:06Z..12-18 00:37Z (150 runs, 131 fixtures jobs that ran): 115 green, p50 8.7 min, p90 9.8, p95 9.9, max 10.0 against timeout-minutes 10; 16 jobs (12%) cancelled at 10.0-10.3 min (6 pull_request, 6 push, 4 merge_group; e.g. runs 50193553061, 50189986101). Baseline counts only the 4 merge_group cancels, the ones that eject a queue entry. The "Shell fixture suites" step is ~9.5 min of the job.'
  target: 0
  after_days: 7
ratchet-release: []
field-changes:
  - gate: wf.scripts-test.fixtures
    field: timeout-minutes
    from: '10'
    to: '20'
---

`fixtures` is a required check, and it now runs 8.5 to 10 minutes against a 10-minute limit set in September, when it took about 1 minute (ledger 260919-175514). One run in eight is cancelled at the limit after its suites pass, which reds the required check and ejects PRs from the queue. The real p95 is above 10: the green runs are squeezed against the cap.

20 minutes puts today's p90 at 49%, inside the 60% headroom objective. This is a stopgap, not a speed-up. The follow-up is to find what grew in the shell fixture suites (`scripts/run-scripts-suites.sh --suites fixtures`) and split them across two jobs or move the slow ones to `harness`; then lower the limit again. Revert sooner if p90 climbs past 12 minutes: that means the suites are still growing, not just near the limit.
