---
id: 261209-074719
title: The queue reuses a PR's pass only when the PR leaves the way that pass is made unchanged
kind: experiment
status: proposed
actor: agent
gates:
  - wf.docs-openapi-check.attest
  - wf.docs-openapi-check.openapi-fresh
  - wf.lint.attest
  - wf.credential-free-build.attest
  - wf.scripts-test.attest
  - wf.codex-binary-macos.attest
prs: []
hypothesis:
  metric: 'gate.wf.docs-openapi-check.openapi-fresh.real_catches@merge_group'
  baseline: 0
  baseline_source: 'Ledger 261207-171910 (origin/main 0fbc41ab5a, 2026-12-09): the queue reuses a PR-head pass found by check name alone, whatever files the PR itself changes.'
  target: 0
  after_days: 14
  slo: main-green
ratchet-release: []
field-changes: []
---

Follow-up to ledgers 261124-012610 and 261207-171910, from a review of the second.

`scripts/attest-pr-check.sh` decides when a merge-queue entry may reuse a check that already
passed on the PR's head. Two rules are added.

- **Every context:** no reuse when the PR changes a workflow or a local action (`.github/workflows/`,
  `.github/actions/`), or one of the scripts that decide a reuse: `attest-pr-check.sh`,
  `scripts-test-scope.sh` or `queue-repeat-guard.sh`. Both names of a rename count. The PR's file
  list must be complete, or there is no reuse.
- **openapi-fresh:** a new optional `<workflow-path>` argument. With it, the passing run's check suite
  must belong to that workflow's own `pull_request` run on the head, and that run must be for this
  PR into `main`. `docs-openapi-check.yml` passes its own path, and its attest job gains `actions: read`.

`scripts-test-scope.sh`'s `openapi` list gains the two scripts and the generators' other inputs: the
root, server, site and shared `package.json` files, `pnpm-lock.yaml`, `VERSION`, the two
`scripts/lib` helpers that `docs:export-api` runs, and `packages/marketplace/`.
`docs-openapi-check.yml` pins `actions/checkout`, `pnpm/action-setup` and `actions/setup-node` by
SHA, the same pins the other workflows use.

Known limit: in a merge group, the workflow file comes from the group commit. The script's workflow
rule covers accidents, not a deliberate edit to the workflow itself. That needs the ruleset to run
the workflow from `main`. Until then, the push-to-main run is the backstop.

Cost: the real check runs in the queue for PRs that change workflows or those scripts. They are a
small share of entries.
Target: no reused pass lets a break that the check would catch reach main.
Evaluate: Dec 23.

Revert if the extra real runs cost more queue time than they are worth, measured as above.
