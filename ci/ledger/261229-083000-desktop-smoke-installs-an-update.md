---
id: 261229-083000
title: desktop-smoke installs a real update once a day
kind: experiment
status: proposed
actor: agent
gates: [wf.desktop-smoke.packaged-runtime]
prs: []
hypothesis:
  metric: gate.wf.desktop-smoke.packaged-runtime.failure_rate@schedule
  baseline: 0
  baseline_source: 'The last 21 daily runs before 2026-12-29 were all green.'
  target: 0.05
  after_days: 14
ratchet-release: []
field-changes: []
---

No gate installs an update. `desktop-smoke` launches the packaged app, and the updater's unit
tests mock Electron, so a build that packages and starts could still fail to replace the
version people have. An Electron major is when that is most likely.

The new last step takes the newest older release, signs it and this build with one throwaway
certificate, and lets the release update itself from a local feed. The bundle must become this
build, start, and still have the data the release wrote plus a made-up channel and message. It does
not prove the real Apple signature; `desktop-release.yml` does. The Windows half is `261230-202241`.

It runs on the daily and manual runs only, never on a push, so the push time should not move
(median 24.9 minutes over the last 15 green push runs).

Check: the daily run stays green for 14 days with this step in it. A red that names a real
update fault is the step doing its job, not a reason to remove it.
