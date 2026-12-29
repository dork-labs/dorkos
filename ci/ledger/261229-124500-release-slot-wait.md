---
id: 261229-124500
title: A run that waits for the 12:07 UTC slot starts the daily cut on a day with no merge after it
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-slot.slot-wait
prs: []
hypothesis:
  metric: tracked.release-slot-start-minutes
  baseline: 1440
  baseline_source: "`gh run list -w daily-release.yml`, Dec 22 to 29 2026. First run after 12:07 UTC, in minutes after it: 41, 0, 15, 28, 38, 6, 4, and on Dec 29 none until a person dispatched the cut at 12:33 (counts as 1440 by the metric's definition). The workflow's own schedule fired 2 to 6 times a day in that week, of 73 ticks."
  target: 10
  after_days: 14
ratchet-release: []
field-changes: []
---

The daily cut starts within minutes of its slot every day, with no person, whether or not
anything merges around then.

Why it stalled on Dec 29: the last merge landed at 11:33 UTC, the last wake came at 11:40 and GitHub ran
none of the schedules in the wake list between 11:35 and 12:33. The day's cut was held until
12:32 for another reason, but with no hold nothing would have started it either.

- `.github/workflows/release-slot.yml`: a push to `main`, or a schedule tick, from 06:20 UTC
  starts it. It sleeps until 20 seconds past the slot and ends. No permission, no secret, no
  checkout, no input, never on a pull request. Outside those hours it ends at once.
- `daily-release.yml` lists it as a wake. `due` still decides, so there is one cut a day and a
  hold still holds.
- Why a wait and not a dispatch: a run that a push or a schedule started wakes `workflow_run` by
  itself when it ends, so this needs no token. Every day from Dec 22 to 29 had 6 to 18 merges
  in those hours, and one is enough.
- Fixtures: `scripts/test-release-slot.sh`, `scripts/test-daily-release.sh`.

The cost is one idle runner for up to 5 h 47 min a day, a few seconds per other push to `main`,
and one more `daily-release` wake for each. None of it is on a pull request or in the merge queue.

Measure: the metric above for the next 14 slots with no hold set at 12:07.

Revert if a day is cut twice, or if the extra wakes replace a pending cut or rollback that a
person dispatched.
