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
  baseline: 3
  baseline_source: 'Actions runs API (gh run list, daily-release.yml), read 2026-12-17, the 15:07 UTC slots of 2026-12-10 to 12-16 (7 days), daily-release slot only, by the metric definition (a plan job from any trigger starting within 30 minutes). The cron alone missed all 7 (its runs were created 7.4 to 20.8 h late). The CLI Smoke Test backstop started plan in time on 12-10 (run 48581563280), 12-11 (48809849068) and 12-15 (49577014113); a hand dispatch took the 12-16 slot at 00:56 UTC. Missed: 12-12, 12-13, 12-14 = 3. The slot moves to 12:07 UTC with this change (ledger 261217-220709), a quieter hour for pushes, so the backstop alone would likely catch fewer.'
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
  prompts. Each firing is one try with no retry loop, so `MAX_FAILED` (which counts only cron and
  backstop runs) is unchanged. In winter the 07:07 firing is a second try if the 06:07 run did
  not finish the slot; `due` guards it like any other run. Security read the plan on Dec 17.
- The cron and the backstop stay as fallbacks.

Target: at most 1 missed daily-release slot (plan not started within 30 minutes) in 14 days, on
days the Mac is on. Revert if any day cuts twice, if the timer ever prompts on the Mac, or if a
respect_slot dispatch ever skips `due`.
