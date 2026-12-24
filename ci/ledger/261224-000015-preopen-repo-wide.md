---
id: 261224-000015
title: pnpm check preopen runs the repo-wide checks first CI runs fail on
kind: experiment
status: proposed
actor: agent
gates: []
prs: []
hypothesis:
  metric: tracked.first-try-pr-pass-rate
  baseline: 0.14
  baseline_source: '.temp/board/first_red.json (hand audit, Dec 23 2026; .temp/coord/preopen-gate-proposal.md): 4 of 29 PRs green on their first head, 19 of 23 red in the Dec 22 night window and 6 of 6 red on Dec 23'
  target: 0.5
  after_days: 7
ratchet-release: []
field-changes: []
---

Most PRs fail their first CI run on deterministic repo-wide checks no local step
ran: `pnpm typecheck:scripts`, the vocab gate, and the server's tool census tests
over the whole composed registry (#6104, #6117, #6120). `pnpm check preopen` now
always runs `typecheck:scripts`, `check:vocab-gate`, `check-nul-bytes.sh` and
`check-dead-doc-paths.sh` (the required jobs' own invocations), and the four tool
census tests when the change reaches what they read (`reachesToolCensus` in
`scripts/verify-proof/preopen.ts`). `scripts/open-pr.sh` warns when HEAD has no
preopen proof; it never refuses and its exit code is unchanged. Running it stays
optional (contributing/ci.md): CI still judges.

Hypothesis: a first-try pass rate of at least 50% within 7 days, by the same hand
audit over that week's PRs. Counter-metric: the wall-clock minutes of a
`pnpm check preopen` run, read from a few runs by hand; a run much past ten
minutes undoes the point.

If the rate does not move, the warning is not enough and the next step is a hard
gate in `open-pr.sh` (the proposal's stamp check); only then, and with its own
entry. Revert the new steps if they flake or the counter-metric balloons.
