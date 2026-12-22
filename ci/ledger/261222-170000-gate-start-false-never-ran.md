---
id: 261222-170000
title: The gate-start alarm also counts check-runs after its re-reads, and re-reads an unknown conflict state
kind: incident-fix
status: proposed
actor: agent
gates: []
prs: []
hypothesis:
  metric: tracked.unalarmed-red-stretches
  baseline: 2
  baseline_source: 'Dec 22 2026, two false "never ran" alerts. (1) The 14:17Z tick: "never ran: #5982 at 2c622ff has no run of pr-gates, not-held, release-window", although all three runs were created at 13:34:23Z and each had a job started within 7 s (release-window passed by 13:34:30Z; pr-gates passed on a re-run at 13:36Z; not-held, red while the PR was held, passed at 14:06:57Z after the hold was lifted); the runs list must have come back short. (2) A dry run of this change: "never ran: #5977 at d0d2850", a PR GitHub reported as mergeable_state unknown on the first read and dirty a minute later; a conflicting PR gets no runs at all.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Builds on ledger 261222-150000 (#5987), which reads a head that seems to miss a gate a second time,
by sha and by branch, and makes a cut-off runs list exit 2. This adds two things.

**A check-runs backstop.** If a gate is still missing after those re-reads, the commit's check-runs
from the `github-actions` app count too: a check-run of the gate's name that did not end in
`startup_failure` means the gate started. A gate's check-run carries its job's name, which is the
gate's. On #5982 at 2c622ff the 14:17Z tick saw no run of any of its three gates, though every run
existed (one had finished 43 minutes earlier), so the runs index can stay short; the checks API is
a separate source. It is read only when a gate is still missing, so a normal tick costs nothing
more.

**An unworked-out conflict state.** GitHub works out `mergeable_state` on demand, so a first read
can say `unknown` for a PR that conflicts with main, and a conflicting PR gets no runs. The alarm
skipped only `dirty`. During a dry run on Dec 22 it named "never ran: #5977 at d0d2850" (no runs,
no check-runs; `unknown` on the first read, `dirty` a minute later). It now reads the PR again,
twice, `MERGEABLE_WAIT` seconds apart (3 by default); still unknown, it judges the PR and says so in
the line.

Pinned in `scripts/test-gate-start-alarm.sh` (35 to 47 checks, beside 261222-150000's): queued gate
runs count; check-runs fill gaps the runs reads leave; another app's check-runs and a check-run
that ended in `startup_failure` do not count; check-runs are not read when every gate is in the
runs list, and unreadable when needed exits 2; unknown then dirty is not judged; null, unknown,
then clean is judged; still unknown after three reads is judged with the note. Removing the
check-runs backstop fails 2 checks; removing the re-read fails 3.

Evaluate Jan 5, with 261222-150000: no "never ran" line for a head whose gates had a run or a
GitHub Actions check-run before the tick, or for a PR that conflicts with main.
