---
id: 261212-213524
title: Desktop Smoke times the Updating your data window during a real backup
kind: experiment
status: active
actor: agent
gates: [wf.desktop-smoke.packaged-runtime]
prs: []
hypothesis:
  metric: gate.wf.desktop-smoke.packaged-runtime.failure_rate
  baseline: 0.0
  baseline_source: 'gh run list, Desktop Smoke on main, the 40 runs before Dec 12 2026 21:07 UTC: 33 success, 6 cancelled (superseded), 0 failure. Job time ~19 min (run 49026373521).'
  target: 0.05
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5688 shipped the "Updating your data" window. On a real upgrade the server takes its
pre-migration backup on its main thread (QA measured ~97 s on real data), and nobody had
measured whether the window keeps visibly moving meanwhile. Desktop Smoke now proves it on
every push to main and every daily run:

- `smoke-data-update/seed.ts` (before the native rebuild) makes a data folder with exactly the
  migrations v0.152.0 shipped, read from that tag's journal, and 4 GB of made-up recorded turn
  text: the table the backup's scrub deletes and vacuums, so the copy, delete and vacuum all
  run on it.
- `smoke-data-update/run.ts` launches the packaged app on that folder and captures the screen about
  four times a second, hashing the pixels below the menu bar. The backup's length comes from
  the server's own `[DB] backup done (…)` line. It fails if the backup is under 30 s (too short
  to count: raise `DATA_UPDATE_SEED_MB`), if the window goes over 5 s with no visible change,
  if samples are over 2 s apart, or if no two samples in a row were ever the same (a detector
  that cannot see stillness cannot see a freeze).

Why screen captures: the packaged app refuses every debugging switch, so its page cannot be
read over remote debugging, and pixels are what a person sees. Frames are saved to the
`data-update-proof-macos` artifact with `result.json`.

First run (branch dispatch, run 49029598450, 3 GB seed): seed 25 s, backup 43.2 s, longest gap
with no visible change 1.4 s, 238 samples, 43 changes, widest sample interval 0.6 s. The kept
frames show the window reading "Backing up · Step 1 of 4". The seed is now 4 GB for margin
over the 30 s floor.

Cost: about 2 more minutes of the macOS job (seed, then the timed launch);
`timeout-minutes` goes from 30 to 45 because the whole job already took 19-28 minutes.

Hypothesis: the new step adds no flaky reds. Desktop Smoke's failure rate on main stays at or
under 5% over 14 days. Revert, or fix the step, if it fails on main with no change to the
window or the backup (a red from the sampler, the seed or disk, not the window). A red for a
gap over 5 s is the check working: fix the window, never loosen the bar.
