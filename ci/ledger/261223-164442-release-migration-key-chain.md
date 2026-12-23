---
id: 261223-164442
title: The daily cut follows stacked config migration keys to the top one
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.cut
prs: []
hypothesis:
  metric: tracked.merged-to-released
  baseline: 17
  baseline_source: 'v0.159.0, Dec 22 2026: about 17 h from the median merge in its range to publish (read by hand, ledger 261223-150300). On Dec 23 the automatic cut picked P and the release commit refused it: the table at P held the pending keys 0.160.0 and 0.161.0, and the migration floor took 0.161.0 for a typo because it is not the next patch or minor after 0.159.0, so the release waited on a hand dispatch with version=.'
  target: 24
  after_days: 14
ratchet-release: []
field-changes: []
---

A release whose pending config migration keys stack cuts automatically at the top key, with no
version given by hand.

The table's own rule opens each new key right above the newest tag, and when that key is taken
by a migration that has not shipped, the author opens the next minor above it ("0.160.0 is
taken, so this opens 0.161.0"; 0.142.0/0.143.0 and 0.145.0/0.146.0/0.147.0 stacked the same
way). `scripts/release/migration-floor.ts` checked only the newest pending key against the next
patch and the next minor after the last release, so any stack of two refused as a typo and
stopped the daily cut until a person dispatched `version=`.

- `applyMigrationFloor` now takes every pending key (sorted). The first must be the next patch
  or the next minor after the last release, and each one after it exactly the next minor after
  the one before; the release is raised to the top one, and the reason names the stacked keys.
  A first key further up, a gap in the chain or a major jump still refuses with the typo
  message, which for a gap also names the key below the break. `--version` is unchanged.
- Nothing else in the cut computes or bounds the version: `daily-release-cut.sh` plans and cuts
  at the plan's version, a resume re-plans and compares, and `release-gate.sh` reads the range
  since the newest tag below the version it is given, the same for 0.160.0 and 0.161.0.
  `daily-release.sh cut_answer` still asks the gate at the next minor while choosing P, so a
  hand RELEASE-OK Security posts at that step names the next minor, not the chained version;
  TAG then asks at the planned version and names the one it needs.

Pinned in `scripts/release/__tests__/migration-floor.test.ts` (the floor cases moved out of
`release-commit.test.ts`, which was over 500 lines, plus five chain cases). Evaluate on the next
releases whose range holds two or more new config migration keys. Revert if a cut follows a key
the table's rule never opens, or if a stacked release still needs a hand `version=`.
