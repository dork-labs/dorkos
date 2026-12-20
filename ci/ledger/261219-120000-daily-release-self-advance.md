---
id: 261219-120000
title: A daily release in flight advances by itself, and a late cron no longer delays the cut
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.due
  - wf.daily-release.plan
  - wf.daily-release.slot-done
prs: []
hypothesis:
  metric: tracked.release-hand-dispatches
  baseline: 5
  baseline_source: "daily-release.yml as of Dec 19 2026: once the day's slot is used, every later cron or backstop run skips `plan`, so each step after the cut (tag, publish, surfaces, homebrew, backmerge) needs its own `-f action=advance` dispatch, five per release when nothing fails."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

With `plan` running on every trusted wake and `workflow_run` on the release's own
sub-workflows, a release reaches back-merge with zero `workflow_dispatch` runs; a
missed 12:07 UTC cron delays the cut by at most about 20 minutes.

- `due` still decides one thing, whether a NEW cut may happen today
  (`scripts/timed-slot.sh`). Its cap of three failed runs a day now counts only
  runs whose `cut` job failed (`SLOT_JOB=cut`, read from the failed runs' jobs),
  so failed advance-only runs never use up the day's cut. `plan` now runs on every trusted wake and
  passes that answer to `decide` as `SLOT_DUE`: a release in flight, and the owed
  Homebrew of the latest release, advance whatever it says; with nothing in flight
  a slot not due is `NONE today's slot is not due or already used`.
- `slot-done` records the slot only for a cut the slot let on (or a dispatched cut,
  as before). An advance, a WAIT or a NONE no longer uses the day's slot, so a
  release that finishes after 12:07 lets that day's cut go ahead on the next wake.
- New wakes: a cron net at :17, :37 and :57, and `workflow_run` on Browser Native
  Release Artifact, Release Publish, Desktop Release, Publish Docker Image and
  Update Homebrew Formula, beside CLI Smoke Test.
- Security's rules (Dec 19): `due` goes on only for a schedule, or a finished run
  started by a schedule, dispatch, workflow_run or push, from this repository, on
  main or a tag vX.Y.Z; `plan` needs `due`'s `trusted` output. Nothing else of the
  waking run is read. The concurrency group stays, `cancel-in-progress: false`.
- No new secret. One new app token permission: `advance` mints a merge-tail app
  token with `actions: write` only, used only by the dispatch step, so each
  dispatched run's finish starts a `workflow_run` (a GITHUB_TOKEN dispatch starts
  none). The merge-tail GitHub App's installation must have Actions: write, or
  that mint step fails. Today it has no actions permission, so the mint is
  `continue-on-error` and the dispatch step falls back to GITHUB_TOKEN, with a
  warning; `advance` keeps `actions: write` for that, and can drop to `read`
  once the grant is in. On the fallback a dispatched run's finish wakes nothing
  and the 20-minute net carries the next step: the wake-on-finish needs the app
  grant (Dorian, pending).
- A wake while a sub-workflow still runs dispatches nothing, and a failed
  Release Publish is refused, never re-dispatched by itself.
- Pending-dispatch risk: GitHub keeps one pending run per concurrency group, so a
  rollback dispatched while an advance runs can be replaced by the next wake.
  After dispatching a rollback, check that it started.

Measure: `gh run list -w daily-release.yml` for the next two releases, counting the
dispatch runs between each cut and its back-merge PR (target 0), and the minutes
from 12:07 UTC to the cutting run's start on days the 12:07 cron was late or
missing (`tracked.timed-slot-misses`). Evidence against the second half already:
sub-hourly crons here have started rarely (ledger 261217-220709), so the net may
not fire every 20 minutes; the release's own `workflow_run` wakes carry the advance.

Revert if any day cuts twice, if a wake ever acts for a pull request's run, or if
the extra runs push Actions minutes past the budget.
