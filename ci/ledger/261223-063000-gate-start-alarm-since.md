---
id: 261223-063000
title: The gate-start alarm covers the windows of ticks that failed (SINCE), and skips PRs idle since the last window
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The alarm keeps no state: each tick judges only its own fixed window, counted back from now. A
tick that fails (a timeout, a TLS error, a call deadline from #6073) leaves its window unjudged for
good, so a gate that never started in that hour is never reported (DorkOS Code, Dec 23).

- **`SINCE`:** the time of the last tick that read GitHub. ci-steward's wrapper passes it from
  `state/gate-start-last-ok`, which is written only after a run that read GitHub (Security read
  sha256 250618b5, Dec 23). Every window's start moves back over the failed ticks, up to a day.
  Unset, malformed, or one window old, it changes nothing, so no window is judged twice.
- **Idle PRs:** a PR not updated since the start of the last tick's window has no push in either
  window, so it is not read. The start comes from the same widened windows, so the skip never drops
  a PR the tick judges.

Replaces #6070, whose timing half #6073 covered differently (four PRs at a time, a deadline per call).

Pinned in `scripts/test-gate-start-alarm.sh` (57 pass): tick N fails and a head pushed in its window
is named by tick N+1 given `SINCE`; a good tick before means the window is not judged twice; a
malformed `SINCE` changes nothing; `SINCE` reaches back a day at most; the `updated_at` skip holds
both ways.

Evaluate Dec 30: after any failed tick that week, the next good tick's output covers the failed
hour (spot-check one by hand against the PRs pushed in it).
