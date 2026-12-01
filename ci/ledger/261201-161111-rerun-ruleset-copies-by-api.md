---
id: 261201-161111
title: The re-run helpers re-run an org ruleset's copy of pr-gates and release-window through the REST endpoint
kind: incident-fix
status: proposed
actor: agent
gates: [wf.security-verdict.security-verdict]
prs: []
hypothesis:
  metric: gate.wf.pr-gates.pr-gates.failure_rate@pull_request
  baseline: 0.89
  baseline_source: 'Dec 1 2026, 15:49-16:09Z, org ruleset 28474099 in evaluate: 8 of 9 ruleset-copy pr-gates runs stayed failed after their lens verdict. security-verdict found them (#4902) but logged "could not re-run pr-gates run <id>": gh run rerun looks up the run workflow, which 404s for a ruleset copy. A REST rerun of the same ids worked.'
  target: 0.1
  after_days: 7
ratchet-release: []
field-changes: []
---

`security-verdict.yml` and `release-window-refresh.yml` call `POST /actions/runs/{id}/rerun`, not
`gh run rerun`. `gh run rerun` first resolves the run's workflow by id, and that 404s for an org ruleset's copy.
auto-revert and rolling-bisect keep `gh run rerun`: they re-run test and browser-test runs, which are never
ruleset copies. Revert if a re-run of a repository workflow regresses.
