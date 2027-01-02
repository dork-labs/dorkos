---
id: 261230-202241
title: The Windows dry run installs a real update once a day
kind: experiment
status: proposed
actor: agent
gates: [wf.desktop-windows-package-dry-run.package]
prs: []
hypothesis:
  metric: gate.wf.desktop-windows-package-dry-run.package.failure_rate@schedule
  baseline: 0
  baseline_source: 'The 12 daily runs from 2026-12-19 to 2026-12-30 were all green.'
  target: 0.05
  after_days: 14
ratchet-release: []
field-changes: []
---

No scheduled run ever started the packaged Windows app. The dry run packages and installs it, then
stops, so a build that installs but does not start, or cannot replace the version people have,
would reach them.

The new last step starts this build with no earlier data. Then the newest older release takes its
place, writes its own data, finds this build on a local feed and installs it when it quits. The
installed app must be this build byte for byte, start, and still have the data. The script's
header (`apps/desktop/scripts/update-proof/windows.ts`) says what it does not prove.

It runs on the daily and manual runs only, so a push takes as long as before. A green push run no
longer closes the red issue, because it skipped this step and can't say it is fixed. The next daily
run closes it.

Check: the daily run stays green for 14 days with this step in it. A red that names a real start or
update fault is the step doing its job, not a reason to remove it. Revert if it is red for reasons
of its own, such as the quit through the app's window not working on the runner.

`261211-201916` measures the same job by hand, on a different number: packaging breaks first found
by a release. This step does not change that count.
