---
id: 261201-123359
title: Release Publish leaves one closed release-record issue per publish
kind: hygiene
status: proposed
actor: agent
gates: [wf.release-publish.record]
prs: []
ratchet-release: []
field-changes: []
---

Security's condition R4 for taking the daily release live (DOR-5574): once no person approves an npm
publish, each publish leaves one record and Dorian hears about it. The new `record` job runs after
`publish` succeeds, with `issues: write` and `github.token` only, no secret and no environment, and runs
main's `scripts/release-record.sh`. It opens one issue "Released vX.Y.Z", labelled `release-record`
(created when missing), assigns it to doriancollier so GitHub notifies him, and closes it. The body is
the version, the release point P, the run id with its link and the rollback command, nothing else. Every
argument is checked for its format before any call. A re-run finds the labelled issue and opens nothing
new; when assigning does not take, the record is still opened and closed, with a warning.
`scripts/test-release-record.sh` pins the calls, the body, the refusals and the job.

`release-publish.yml` was already over 500 lines, so comments that repeated each job's own comment were
shortened to keep it at 509 lines. The smoke job's `mkdir -m 700 -p` became `(umask 077 && mkdir -p ...)`
(actionlint SC2174, already on main): the throwaway home is now 700 as well as the two folders in it.

Nothing measurable in the pipeline should move: one short job after npm. Revert or rework if the job
fails on a publish that succeeded (a permission or label error), or if a version gets two records.
