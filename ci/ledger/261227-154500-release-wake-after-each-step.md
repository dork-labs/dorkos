---
id: 261227-154500
title: Each run the daily release dispatches gets a waiter that wakes the release when it ends, and after a publish when npm shows the version
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-wake.wake
  - wf.daily-release.advance
prs: []
hypothesis:
  metric: tracked.release-step-wake-minutes
  baseline: 1440
  baseline_source: "v0.165.0 (Dec 27 2026), read from `gh run list -w daily-release.yml`: the native artifact build finished at 14:03Z and Release Publish started only from a person's action=advance at 14:04:31Z; Release Publish finished at 14:14Z, npm showed the version at 14:31:57Z, and the surfaces started only from a person's action=advance at 14:32:28Z. A person's dispatch counts as 1440 by the metric's definition. The net fired twice between 05:45Z and 14:04Z."
  target: 10
  after_days: 14
ratchet-release: []
field-changes: []
---

A release in flight takes its next step within minutes of the last one ending, with no person,
even when GitHub drops the net's ticks.

Why it stalled: GitHub starts no `workflow_run` for a run that `GITHUB_TOKEN` dispatched, and
`advance` dispatches with it until the merge-tail app has Actions: write. So a finished artifact
build, QA run, desktop release, Docker image or Homebrew update woke nothing. The app permission
alone would not fix the publish: npm shows a version 11 to 18 minutes after Release Publish ends,
so a wake at its finish reads "waiting for npm to show it" and stops.

- `.github/workflows/release-wake.yml`: a dispatch only, on main, Actions: write and nothing
  else, no secret, no checkout. It waits for one run to complete (any conclusion), for npm after a
  successful Release Publish (and five minutes for its caches to agree), and until no `daily-release` run is waiting to start; then it
  dispatches `daily-release.yml` with `action=advance`. `advance` never starts a new cut. The last
  wait is there because a concurrency group keeps one pending run, the newest: a dispatch would
  replace the day's cut or a person's rollback.
- `daily-release.yml`: the dispatch step starts one per run it confirmed by id, with the
  workflow token, whether or not the app token was minted. One that does not start is a warning.
- `release-record.sh`: a cut that such an advance resumed is recorded as a backstop, not as a hand
  dispatch. `tracked.release-hand-dispatches` counts a person's dispatches only.
- The cron net and the `workflow_run` wakes stay.
- Fixtures: `scripts/test-release-wake.sh`, `scripts/test-daily-release.sh`,
  `scripts/test-release-record.sh`.

The cost is one idle runner per dispatched run: about 3 to 4 hours a release, never on a pull
request or in the merge queue.

Measure: on the next 5 releases, the metric above, and the count of `release-wake` runs per
release (expected 6: release-qa, the artifact, the publish, two surfaces, Homebrew).

Revert if a wake replaces a pending `daily-release` run, if one release gets more than 12
`release-wake` runs, or if a failed wake turns an `advance` job red.
