---
id: 261206-013548
title: Releases never hold merges to main; release-window drops the npm wait, and a hand release is named by RELEASE_HAND_PR instead of MERGE_FREEZE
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
The PM's call (Dec 8): remove rule 3, stop using `MERGE_FREEZE` for release cuts, keep rule 2, keep
`MERGE_FREEZE` for incidents only. Security read the design before the code (Dec 8) and set the
conditions on the hand-release pass below. Refs DOR-5574 (go-live of the daily release) and
DOR-5612 (removal of the hand-release path).

**Hypothesis.** If `release-window` stops holding ordinary PRs while a release is cut, and a hand
release no longer needs `MERGE_FREEZE`, then no PR waits on a release, and nothing that ships
changes, because the ship gate (`scripts/release-gate.sh`) re-proves the tagged commit P at tag and
publish time and the publish runs from a clone whose `main` is the tag.

**Why.** Every freeze on record came from the hand release (`/system:release` 6.8–6.10): it set
`MERGE_FREEZE` before opening the release PR and kept it until npm showed the version, and rule 3
("no other PR merges until main's VERSION is on npm") enforced the second half. All the failed
`release-window` runs of Nov 28–30 were those waits (0.143.0, 0.144.0, 0.144.1), and 0.147.0 froze
main again on Dec 7–8. Daily release (`DAILY_RELEASE_LIVE`) is not live, so the hand release is the
only path today; it has to keep working without a freeze.

**Change.** `scripts/release-window-check.sh`:

- Rule 3 is gone. A PR or queue entry that does not change VERSION passes unless `MERGE_FREEZE`
  stops it. The check reads npm only for a back-merge and for the previous release under a queued
  release.
- Rule 2 keeps the merge-tail app's proven back-merge (a–d unchanged). Its transitional
  hand-release pass is now keyed on a new repository variable, `RELEASE_HAND_PR`, never on
  `MERGE_FREEZE`. Security's conditions: the value is exactly `<pr-number>@<40-hex head SHA>`
  (anything else counts as unset and prints a warning); it passes only that PR at that exact head;
  the PR comes from this repository and changes only rule 2(b)'s release files by name and status;
  each pass prints a `::notice` and a job summary line; a value naming a PR that is no longer open
  prints a `::warning`. In the queue the release still goes in alone, with the previous release on
  npm. `RELEASE_HAND_PR` freezes nothing.
- Rule 1 (`MERGE_FREEZE`) stays as an emergency brake for incidents. No release step sets it, and it
  no longer lets a release through. Each set and lift gets a line in the freeze log below.
- `open` means no freeze. `release-window-refresh.yml` loses its Release Publish trigger and the npm
  wait that only served rule 3; it keeps push-to-main, a PR's failed first attempt, dispatch and the
  cron.
- `/system:release` drops every freeze step. The release PR opens on hold, is named with
  `RELEASE_HAND_PR`, and enters the queue when it is empty; the variable is deleted once the PR
  merges. Config migrations land first in a prep PR; the blog post and media archive land in a
  notes PR after npm. The tag step re-runs the merged commit's full run if a later merge to main
  replaced it while it was pending. The publish always runs from a throwaway clone whose `main` is
  the tag with no upstream (pnpm's up-to-date check fails once main has moved). After the publish,
  `git diff --stat P vX.Y.Z` must be empty.

**What still guarantees the release tree.** The ship gate answers SHIP for P itself before
`release:tag` and again inside each `publish:*`: P is on main's first-parent history and not
reverted, its own full runs on main are green, every required check passed on it in the queue, and
every merge since the previous release was Security-read. Merges after P are not in the tag. A
back-merge is still proven file by file against tag vX.Y.Z's commit.

**Metric.** Minutes main spends held by `release-window` for a release. Baseline: the freezes for
0.143.0, 0.144.0, 0.144.1 and 0.147.0. Target: 0. Evaluate after the next three releases, with
`tracked.merged-to-released` (lead time from merge to release) as the guard metric.

**Revert** if a VERSION change reaches main other than through a proven back-merge or a hand release
`RELEASE_HAND_PR` named at its head, if what was published differs from P, or if `release-window`
fails an ordinary PR with no freeze set.

## Freeze log

One line per `MERGE_FREEZE` set or lift: date and time (UTC), who, set or lift, PR named (or `-`),
why.
