---
id: 261130-202508
title: The daily release takes its surfaces and back-merge steps itself
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.advance
prs: []
hypothesis:
  metric: gate.wf.release-window.release-window.failure_rate@pull_request
  baseline: 0.052
  baseline_source: 'The 1,000 most recent completed, non-cancelled release-window runs on pull_request created from Nov 23 to Nov 30 2026 (the listing caps at 1,000): 52 failed, 948 passed. 0.144.0 froze main from 12:58Z and again from 17:52Z on Nov 30; every release so far sets MERGE_FREEZE.'
  target: 0.01
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5574, ci-steward's half; same family as 261124-132333 (the daily release, dry until
`DAILY_RELEASE_LIVE` is on). Until now `daily-release.yml` stopped after npm: SURFACES and
BACKMERGE failed with "not wired yet", so every release finished by hand under MERGE_FREEZE, and
release-window went red on every open PR while main's VERSION was ahead of npm.

Now, after npm, `scripts/daily-release.sh` takes three more steps, one per run, each behind its own
App token scope (Security's ruling on the plan, conditions 1-10):

- SURFACES: the draft GitHub release from the tag's `## [X.Y.Z]` CHANGELOG section (checked by main's
  `release_mentions.py`), then `desktop-release.yml` and `publish-docker.yml` on main. "Surfaces
  done" is read from those workflows' runs for the tag (new run titles), not from a draft existing.
- HOMEBREW: `update-homebrew.yml` once the release is published with its .dmg.
- BACKMERGE: main's `scripts/release/backmerge.ts` picks the tagged release commit onto main's tip,
  stamps the agent release notes, checks every changed path, commits through the Git Data API onto
  `release-backmerge/vX.Y.Z`, and the step opens its PR to main with auto-merge, through the queue.
  main's VERSION moves only then, after npm already has it, so release-window has nothing to block.

The release-PR lookup also counts only this repository's `release-commit/vX.Y.Z` PR.

Target: two releases in a row with no MERGE_FREEZE and no PR's release-window red during the release
(the failure rate above at 0.01 or less: what is left is real version drift). Evaluate after two live
releases.

Revert the advance job's three branches (and go back to `/system:release` 6.11/6.11b by hand) if a
back-merge PR or a draft release ever holds anything but the release commit's files and the stamped
notes, a refused step does not open its issue, or a surface run is dispatched twice for one tag.
