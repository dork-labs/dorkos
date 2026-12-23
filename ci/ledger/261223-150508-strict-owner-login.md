---
id: 261223-150508
title: An empty or malformed OWNER_GITHUB_LOGIN fails the red-main alarm and the release record
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5760 follow-up to ledger 261223-105409 (#6098). Security asked that an unusable login fail
clearly rather than quietly assign nobody. `scripts/main-red-alarm.sh` and
`scripts/release-record.sh` now check `OWNER_GITHUB_LOGIN` against `^[A-Za-z0-9-]{1,39}$`. When it
fails, the issue is still opened, commented or closed as before, and the run then fails with an
error that names the variable. The fixtures pin both cases. `secret-environments.test.ts` only
renames a made-up login.

Revert if either job goes red while the repo variable holds a valid login. Evaluate Dec 30: confirm
the alarm and the next release record assigned the owner and stayed green.
