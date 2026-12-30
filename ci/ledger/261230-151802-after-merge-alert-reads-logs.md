---
id: 261230-151802
title: The after-merge alert can read job logs again
kind: hygiene
status: active
actor: agent
gates: [wf.ci-after-merge-alert.alert]
prs: []
ratchet-release: []
field-changes: []
---

`scripts/after-merge-alert.sh` reads a failed job's log to name the failing test and to key the issue
(DOR-5648). `gh api` refuses a response with colour codes unless it gets `--allow-escape-sequences`,
and the script dropped the error, so every issue since #6116 said the log was unreadable.

**The change:** the script passes the flag, prints gh's reason when a log still can't be read, and
matches the key marker only as a whole line. `scripts/ci/failure-key.sh` no longer calls a run
cancelled when its log prints a cancel line and then an error, and a job GitHub reports as timed out is
always filed.

It is measured under ledger 261223-132842, whose 7-day window restarts when this merges.

**Check it** on the first after-merge issue after the merge: it names a test or an error line. If it
says the log could not be read, the reason is in the `ci-after-merge-alert` run.
