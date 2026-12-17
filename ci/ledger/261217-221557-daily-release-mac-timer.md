---
id: 261217-221557
title: 'daily-release starts on time: a Mac timer dispatches respect_slot at the slot'
kind: experiment
status: active
actor: agent
gates:
  - wf.daily-release.due
  - wf.daily-release.plan
  - wf.daily-release.slot-done
prs: []
hypothesis:
  metric: tracked.timed-slot-misses
  baseline: 7
  baseline_source: 'gh run list -R dork-labs/dorkos --workflow daily-release.yml --event schedule, read 2026-12-17 22:20 UTC. The 15:07 UTC slots of 2026-12-10 to 12-16 (7 days) had their schedule run created 7.4 to 20.8 h late (12-16 22:33, 12-16 07:20, 12-15 11:55, 12-14 05:31, 12-13 05:53, 12-12 07:33, 12-11 07:32), so 7 of 7 missed the 30 minute window on the cron. Daily-release slot only; backstop starts not counted.'
  target: 1
  after_days: 14
ratchet-release: []
field-changes: []
---

GitHub's cron cannot start the daily release on time (ledger `261124-161126`, `261217-220709`).
A LaunchAgent on Dorian's Mac (`scripts/launchd/`) now runs
`gh workflow run daily-release.yml --ref main -f action=cut -f respect_slot=true` at 06:07 and
07:07 local time (12:07 UTC is one of them, winter or summer).

- `respect_slot` (boolean, default false) is the one dispatch that goes through `due`, like the
  cron. `plan` runs on `(dispatch && !respect_slot) || due == 'true'`. Before the slot, or once
  any run did today's slot, the run stops at `due`, so it never cuts twice. `slot-done` is
  unchanged: its `due == 'true'` branch already records the slot.
- `daily-release-inputs.sh` refuses `respect_slot` with version, p, confirm=true, rehearse,
  bad_version, or any action but cut.
- The cut record carries `inputs.respect_slot`; the release record shows "scheduled (Mac)".
  Display only.
- No token, secret or keychain item: the timer uses the Mac's existing `gh` sign-in and never
  prompts. One shot, no retry, so `MAX_FAILED` (which counts only cron and backstop runs) is
  unchanged. Security read the plan on Dec 17.
- The cron and the backstop stay as fallbacks.

Target: at most 1 missed daily-release slot (plan not started within 30 minutes) in 14 days, on
days the Mac is on. Revert if any day cuts twice, if the timer ever prompts on the Mac, or if a
respect_slot dispatch ever skips `due`.
