---
id: 261206-013548
title: Releases never hold merges to main; release-window drops the npm wait and the hand-release path
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-window.release-window
  - wf.release-window-refresh.refresh
prs: []
ratchet-release: []
field-changes: []
---

Dorian, Dec 5/6 in #dorkos-app: "I want automatic and manual releases to not freeze merges to main."
Refs DOR-5574 (go-live of the daily release) and DOR-5612 (removal of the hand-release path).
Security read the design before any code (ci-steward `docs/design-release-no-freeze.md`).

**Why.** Every freeze on record came from the hand release (`/system:release` 6.8–6.10): it set
`MERGE_FREEZE` before opening a release PR to main and kept it until npm showed the version, and
release-window's rule 3 ("no other PR merges until main's VERSION is on npm") enforced the second
half. All the failed `release-window` runs of Nov 28–30 were those waits, for 0.143.0, 0.144.0 and
0.144.1. On the release-branch path (`daily-release.yml` cut → `release/vX.Y.Z` →
`release-publish.yml` → merge-tail back-merge) main's VERSION changes only through the back-merge,
after npm, so rule 3 could never fire there.

**Change.** `scripts/release-window-check.sh`:

- Rule 3 is gone. A PR or queue entry that does not change VERSION passes unless `MERGE_FREEZE`
  stops it. The check reads npm only for a back-merge.
- Rule 2's transitional hand-release path is gone. A PR into main that changes VERSION passes only
  as the merge-tail app's proven `release-backmerge/vX.Y.Z` (a–d unchanged), and in the queue it
  still goes in alone, with VERSION at the base on npm. Any other VERSION change on main fails,
  freeze or not.
- Rule 1 (`MERGE_FREEZE`) stays as an emergency brake that no release step sets. Each set and lift
  gets a line in the freeze log below.
- `open` means no freeze. `release-window-refresh.yml` loses its Release Publish trigger and the
  npm wait that only served rule 3; it keeps push-to-main, a PR's failed first attempt, dispatch and
  the cron.
- `/system:release` 6.8–6.10 now dispatch `daily-release.yml -f action=cut`; there is no release PR
  to main and no freeze.

**What still guarantees the release tree.** Rule 2(c) and a–d at the back-merge: main's VERSION is
only ever a published version, proven file by file against tag vX.Y.Z's commit. Release Publish's
`prove` and `gate` jobs run main's proof and `release-gate.sh`, which must answer SHIP at P before
npm. `release-branch-contents` judges every PR into `release/*`. The desktop and docker release
workflows run main's release-branch check on the tag.

**Order.** Merge only after the go-live sitting's step 6 (`DAILY_RELEASE_LIVE=on`). Before it, the
branch path does not publish, and removing the hand path would leave no way to release.

**Metric.** `tracked.merged-to-released` (lead time from merge to release), and the minutes main
spends held by `release-window` for a release. Baseline: freezes for 0.143.0, 0.144.0 and 0.144.1
(Nov 28–30). Target: 0 minutes held by a release. Evaluate on 2026-12-20, after the first releases
on the branch path with main merging throughout (0.145.0 is the proof run).

**Revert** if a VERSION change reaches main other than through a proven back-merge, or if
`release-window` fails an ordinary PR with no freeze set.

## Freeze log

One line per `MERGE_FREEZE` set or lift: date and time (UTC), who, set or lift, PR named (or `-`),
why.
