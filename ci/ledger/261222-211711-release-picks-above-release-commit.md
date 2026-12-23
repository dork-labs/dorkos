---
id: 261222-211711
title: Back-merge and the Community guard accept picks above the release commit
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.publish-community.community-pg-green
  - wf.daily-release.advance
prs: []
hypothesis:
  metric: gate.wf.publish-community.community-pg-green.failure_rate
  baseline: 1
  baseline_source: 'v0.159.0, Dec 22 2026. release/v0.159.0 is P 08c7c69f, then the release commit R 5ea44ffc, then a cherry-pick of main fe9b95f1 (PR #5994, merged rebase-only after the cut) at 4276b0fd, which the tag names. publish-community.yml run 51119122549 failed in community-pg-green: "4276b0fd changes scripts/release-qa/rows/rows.py, which is not a release file". The daily-release BACKMERGE step refused on every advance from run 51134589321 on (issue #6005; again in run 51170790472): "the release commit 4276b0fdb9a2 is not one commit on top of main (ahead by 2; its one parent must be the merge base)". Both read the tag commit as the release commit and handle picks only below it.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

A release with a cherry-pick of main above its release commit back-merges and publishes its
Community image with no hand step.

Release/\* PRs merge rebase-only, so a pick that lands after the cut sits on top of the release
commit and the tag goes on the pick. `scripts/release-gate.sh` and the publish accept that shape;
three later steps did not.

- `scripts/daily-release.sh` gets `release_point`: from the tag's commit it steps down over
  commits that each have one parent and exactly one `(cherry picked from commit <sha>)` line
  whose source is on main at B (compare `<source>...B` reads ahead or identical), at most 20.
  The first commit with no pick line is the release commit. `backmerge` (and the rehearsal's
  replay of it) checks that commit exactly as before and passes it to `backmerge.ts --release`.
  The picks above are on main already, so they are not picked again. The PR body names the
  release commit, and the tag and pick sources when there are picks. A commit with a pick line
  that breaks the rule refuses. `release_commit` is unchanged: SURFACES reads the changelog at
  the tag.
- `scripts/release/daily-release-previous.sh` (`previous_facts`, PREVIOUS for the next cut) uses
  the same helper with main as the base, then checks the commit under the picks exactly as before:
  the commit that made VERSION read the version, or a re-cut (`recut_facts` takes that commit).
  The tag must still be at the branch tip. Without this, the cut after v0.159.0's back-merge would
  refuse: "tag v0.159.0 is at 4276b0fdb9a2, which is not the commit that made VERSION read 0.159.0
  nor a re-cut of it". Run read-only against the live repository, the old code gives that refusal
  and the new code gives PREVIOUS 0.159.0 with no refusal.
- `scripts/ci/community-pg-green.sh` steps down the same way before its release-commit file
  check. The sources go into the same `picks` list as the picks below, so step 5 (the first
  test.yml run on main holding the source passed community-pg) covers them too.

Pinned in `scripts/test-daily-release.sh` (491 to 534 checks), `scripts/test-community-pg-green.sh`
(113 to 146), `scripts/test-daily-release-rehearse.sh` (107 to 109) and
`scripts/test-daily-release-cut.sh` (181 to 190). Covered: one and two picks
above, a commit above with no pick line, a source not on main, two pick lines, two parents, more
than 20, unreadable reads, and picks both above and below. Without the fix, 16, 19, 2 and 8 of the
new checks fail. Picks below the release commit still refuse the back-merge, as before. Main's
copy of community-pg-green.sh, run read-only against v0.159.0, passes it (run 51050140146 at P;
the source's first main run 51108553655 passed community-pg).

publish-community.yml runs the tagged commit's own copy of the script, so v0.159.0's image is
not fixed by this change; the next release cut from a main holding it is. Evaluate on the next
two releases. Revert if a release whose tag is its release commit, or one with picks only below
it, refuses where it passed before.
