---
id: 261206-033947
title: Security's checked conditions gate the release in the cloud (release-gate rule 4)
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-publish.gate
  - wf.daily-release.plan
  - wf.pr-gates.pr-gates
prs: []
ratchet-release: []
field-changes: []
---

## What changed

The PM's release rule (Must, Dec 4: a release may not hold a merge that carried Security conditions
until Security has checked it) lived only in a laptop script, `.temp/coord/security-checked-check.sh`,
run by hand before a cut. Dorian's rule is that gates are code and no person approves a publish, so it
moves into `scripts/release-gate.sh` as rule 4, which runs at the daily cut (`daily-release.yml`
`plan`) and again in Release Publish's `gate` job before npm. The design follows Security's design
read, Dec 6.

For each squash merge on main's first-parent history since the previous release (the newest vX.Y.Z tag
below the version, where it meets main), except the merge-tail back-merge:

- the merged head has a passing `security-verdict` or Security's signed review marker;
- if a `security-conditions` status was ever posted on the merged head or the squash commit, the PR
  carries Security's signed CHECKED marker for that repo, PR and squash sha (namespace
  `dorkos-security-checked`).

Security's signed RELEASE-OK for exactly that version and P (namespace `dorkos-security-release-ok`, a
comment on one of the 10 newest `release-ok` issues) stands in for both. Signatures verify against
main's `ci/security/allowed_signers`, which gains the two namespaces for the existing key. Verdict
counting and signature checks now live in one sourced file, `ci/security/signoff.sh`, shared with
pr-gates so both read them the same way. A range over 150 merges is refused unread (RELEASE-OK
covers it), to keep the gate inside the API budget.

## Measure and exit

Metric, read by hand from the gate's facts in each release run: releases refused for a missing review
or CHECKED, and whether every release's range was covered by the gate. Target: every release from now
on has its full range checked by rule 4 (or a recorded RELEASE-OK), and zero hand runs of
`security-checked-check.sh`. Evaluate on 2026-12-20.

Revert (drop rule 4 from `decide`, keep the shared helper) if it refuses a release for a read it
cannot make in the cloud (permissions, API budget) more than once in the window, or if Security
cannot post CHECKED and RELEASE-OK markers with its tooling by the evaluation date. Until then the
laptop script may still run beside it, but it is no longer the gate.

## Follow-up

Dec 6: a signed marker is now found however many comments repeat its first line (Security's Should
S1 on #5304). Tracked in its own entry, 261206-035422.
