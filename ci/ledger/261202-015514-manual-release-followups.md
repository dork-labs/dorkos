---
id: 261202-015514
title: The cut record counts only for its P, survives a late cancel, and the slot counts every failure
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.daily-release.due
  - wf.daily-release.cut
  - wf.review-daily-sweep.due
  - wf.release-publish.record
prs: []
ratchet-release: []
field-changes: []
---

Security t2d's follow-ups to the manual release inputs (ledger 261201-234005, #4958). They land
before `DAILY_RELEASE_LIVE=on`.

**Baseline.**

- `release-record.sh` used the newest cut record for the version whatever its `p`. A record left
  by an earlier cut of the same version, for another P, could name the wrong dispatcher.
- The cut uploaded its record with `if: ${{ !cancelled() }}`, so a cancel after the record was
  written skipped the upload.
- `timed-slot.sh` counted failed cron and backstop runs from one page of 100 failed runs, which
  failed dispatches share. Past 100 it could undercount and let a fourth try run.

**Change.**

- `release-record.sh` uses the newest cut record only when its `p` is the published P. Otherwise
  the dispatcher and the inputs are "unknown", with the reason and a warning. The record's actor
  is not printed, and no older record is used in its place.
- The cut writes `cut-record.json` into the workspace (through a temp file and a move) and
  uploads it with `if: ${{ always() && hashFiles('cut-record.json') != '' }}`.
- `timed-slot.sh` asks GitHub for `total_count` once per trigger with `event=schedule` and
  `event=workflow_run`.
- The cut record holds `github.triggering_actor`, passed through `env:`. The release record shows
  "re-run by X" when it differs from `github.actor`.

**Target.** Rows in test-release-record.sh, test-timed-slot.sh (with 120 and 151 failed runs),
test-daily-release-cut.sh and test-daily-release-inputs.sh. Each new rule was broken by hand
and a row failed.

Revert if a release record names a dispatcher from a record whose `p` is not the release's P, or
if `due` lets a cron or backstop run go after three failed ones in a day.
