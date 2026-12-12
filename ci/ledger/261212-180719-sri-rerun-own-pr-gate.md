---
id: 261212-180719
title: The security review's initializer re-runs only this PR's gate run
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.security-review-initialize.initialize
prs: []
ratchet-release: []
field-changes: []
---

From Security's review of #5394. The "Re-run security-gate for this head" step in
`security-review-initialize.yml` picked the newest `security-gate` run for the head commit and event,
whichever pull request it belonged to. When two pull requests share a commit, it could pick the
other one's run, and this PR's gate was then not re-run automatically. It now keeps only runs whose
`pull_requests` list this PR's number, or whose head repository is this repository. The PR-number
check moved ahead of the lookup, which now uses it.

Hygiene: nothing measurable should move. Revert by reverting the PR if this PR's own gate run is
ever skipped by the new filter.
