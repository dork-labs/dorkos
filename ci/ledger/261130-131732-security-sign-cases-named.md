---
id: 261130-131732
title: Docs name Security's six sign cases, and the security-gate annotation stops saying "Waiting for Security"
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's follow-ups to the Nov 30 wording fix (the `security-review` comment and status say
`pr-gates` decides). AGENTS.md, `contributing/ci.md` and the creating-pull-requests skill now name
all six cases where a PR waits for Security's signed review: Dependabot PRs, fork PRs, outside PRs
changing workflows, scripts, manifests or lockfiles, edits to the review's own workflow, lens
outages, and a lens false alarm Security confirms. They say only those PRs wait. The skill no longer
calls the label Security's sign-off. `security-gate`'s waiting annotation changes from "Waiting for
Security:" to "security-review is waiting: … pr-gates decides the merge". New tests cover the
pending status text and the label-at-head comment branch. Wording only: no state, context or
sensitivity logic changes.

Baseline: Security found 6 wording gaps in the first fix.
Target: none left that tell an author to wait for Security outside the six cases.
Evaluate: with the first fix's entry, Dec 7.

Revert if a test shows a waiting run is reported as approved.
