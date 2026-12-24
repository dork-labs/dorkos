---
id: 261223-105409
title: Pipeline files name the owner's role, and two alarms read the owner's GitHub login from a repo variable
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5760 ("roles in public, names in private"). Workflow and script comments that cited the owner
by name now say "the owner", and script fixtures use made-up people. Two behaviours move off a
hard-coded login: `scripts/main-red-alarm.sh` and `scripts/release-record.sh` assign the login in
`OWNER_GITHUB_LOGIN`, which `ci-main-red-alarm.yml` and `release-publish.yml` pass in from the repo
variable of that name. An empty or malformed login keeps the issue as before and fails the run with an error naming the variable (Security, Dec 23); the issue is still opened,
commented and closed as before. `heavy-order-rank.sh` drops a work-order list key flow no longer
prints, and `hold-reason-check.sh` accepts "owner" or "founder" where it accepted the owner's name.

Revert if the first red-main issue past 60 minutes or the next release record is not assigned to the
owner while the variable is set. Evaluate Dec 30: nothing to measure; confirm both assigned.
