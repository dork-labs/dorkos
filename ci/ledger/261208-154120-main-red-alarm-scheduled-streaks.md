---
id: 261208-154120
title: The red-main alarm watches every scheduled workflow on main, alerting on 2 red runs in a row
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-main-red-alarm.poll, wf.ci-red-budget.measure]
prs: []
hypothesis:
  metric: tracked.unalarmed-red-stretches
  baseline: 1
  baseline_source: 'Dec 8 2026, a read-only run of this change against dork-labs/dorkos: the scheduled ci-steward workflow on main has been red since Nov 21 (first red run 44908288689, newest 47870913916), and no alarm watched it. Ledger 261207-223715 added Evals by name after it was red Nov 29 to Dec 7 unseen; the same gap covers every other scheduled workflow.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Ledger 261207-223715 taught the alarm to read Evals by its schedule runs. Every other
scheduled workflow on main was still unwatched: a nightly or hourly job could stay red for
days with nobody told. The PM asked (via QA, Dec 8) for any scheduled workflow with 2 or more
red runs in a row to alert and name an owner.

On cron and manual polls, and after a scheduled run, `scripts/main-red-alarm.sh act` now also
lists the newest scheduled runs on main (up to 3 pages of 100, about the newest 12 hours, since
several workflows run every 10 to 30 minutes) and watches each workflow found there that `WORKFLOWS` does not already read by schedule. The rules differ from
a listed workflow's in three ways:

- RED needs 2 red runs in a row (`SCHEDULE_STREAK`); cancelled and skipped runs are passed
  over, as before. One red run is `QUIET red-short`.
- There is no STILL-RED comment or assignee: a nightly run stays red until the next night,
  so a comment every 2 hours would be noise. The owner is named in the issue instead, from
  `SCHEDULE_OWNERS` (ci-steward triages any workflow not in it).
- The issue is titled `main schedule is red: <workflow>`. The red budget counts only
  `main is red: ` titles, so it stays out of main's red time (pinned in
  `scripts/test-red-budget.sh`).

The issue closes on the next green schedule run, as before. Not after every push run: those
polls come with each merge, and ~20 extra reads each would crowd GITHUB_TOKEN's hourly limit.
Since cron polls start every 6 to 12 hours in practice, a streak is reported within about 12
hours of its second red run. Known gaps: a weekly workflow is found only on polls inside its
12-hour window, and an issue whose workflow is renamed or removed stays open until closed by
hand. This alarm is the source of truth
for scheduled red streaks; QA's daily reads these issues and does not alert on them itself.

Pinned in `scripts/test-main-red-alarm.sh` (85 to 110 checks): streak decisions, no
escalation, discovery from the schedule run list (deduplicated, unsafe names and non-file
paths skipped, Evals not read twice, paging), the issue's title, owner and body, the close,
and an unreadable list failing the poll only after the listed workflows were handled.

After QA's review (follow-up PR): a workflow renamed while both names are in the window is
watched once, under its newest name (newest run first, then a stable group), so its issue
title never switches between polls. An open schedule issue whose runs then end cancelled or
skipped every time neither closes nor comments; QA's daily watches for that.

Evaluate Dec 22: every scheduled workflow on main that is red 2 runs in a row has a
`main schedule is red` issue within one poll, and the issues it opened were real (not
flakes that cleared on their own). Raise the streak, or drop discovery, if they mostly were.
