---
id: 261201-015520
title: The red-budget check measures main's red time from the main-red issues and flags a breach
kind: incident-fix
status: proposed
actor: agent
gates: [wf.ci-red-budget.measure]
prs: []
hypothesis:
  metric: tracked.unflagged-red-budget-breaches
  baseline: 1
  baseline_source: "Nov 26-29 2026: browser-test push runs on main were red from Nov 26 10:31Z until Nov 29 (66 of 68 runs on Nov 27-28), so every 24-hour window in that stretch was over the share and longest-stretch budgets, and nothing said so: no check measured main's red time."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Guardrail 1 of the thin-gates plan (DOR-5579, step 2). Before the merge queue drops to typecheck and
build, a red main has to restore the layer it dropped. `.github/workflows/red-budget.yml` runs main's
copy of `scripts/red-budget.sh` every 30 minutes. It reads the `main-red` issues the red-main alarm
keeps (ledger 261130-231311; only those opened by github-actions[bot] with a "main is red: " title),
takes each as an interval from its marker's `since` to its close (or now while open), and measures the
24 hours before now: the union of those intervals as a share of the window (two workflows red at once
count once), the stretches of the union begun in the window, and the longest stretch touching it,
measured from its real start.

Over 25%, over 6 stretches, or one stretch over 4 hours is a breach. A breach holds for 24 hours
from the newest breached poll. The script keeps one open `red-budget` issue with the end of the hold
in a body marker, moves it on while the budget stays breached, and closes the issue once the budget
is met and the hold is over. Each run writes the numbers to the job summary.

The issue is the hold's only record for now. A repository variable (`QUEUE_FULL_UNTIL`) is where the
queue plan would read it, but GITHUB_TOKEN has no permission that writes repository variables (its
permission keys have no `variables` scope), so the job does not try. The queue-side reader in
test.yml and browser-test.yml is the next step, with that plumbing decided then.

Pinned in `scripts/test-red-budget.sh`: `decide` case by case (the union, an open stretch counted to
now, a stretch begun before the window, each threshold alone and at its edge, issues not opened by the
bot, the hold's four states), and `act`'s exact GitHub writes through a stub `gh`.

Evaluate Dec 15: every 24-hour window over budget in the period has an open red-budget issue within
one poll, and no window within budget has one. Revert (or raise the thresholds) if flaky push runs
alone keep the hold on most days.
