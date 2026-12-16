---
id: 261216-045904
title: community-pg-green accepts a release branch with cherry-picks once main's suite has passed with each pick
kind: incident-fix
status: proposed
actor: agent
gates: [wf.publish-community.community-pg-green]
prs: []
hypothesis:
  metric: gate.wf.publish-community.community-pg-green.failure_rate
  baseline: 1
  baseline_source: 'Dec 16 2026, after #5734 (40eae30fa6): community-pg-green accepts a release commit T only when its one parent is on main. A release branch that carries a cherry-pick of main (release-publish.yml, DOR-4636) puts the pick between T and main, so the parent check refuses ("its parent ... is not on main") and that release publishes no Community image. Baseline 1 is every such release; none has shipped yet, so this is the rule, not a measured rate.'
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

A release gate rule for Security to read: `scripts/ci/community-pg-green.sh`, steps 2b and 5.

#5734 judges a daily release commit T on its parent P's run when T changes only release files and P
is on main's first-parent history. That leaves out a release branch with cherry-picks: T's parent is
then the last pick, not a main commit, and the gate refuses.

Step 2b walks back from T's parent: each commit not on main (`compare <c>...main` does not read
ahead or identical) must have one parent and exactly one `(cherry picked from commit <sha>)` line;
its source is kept and the walk goes on, at most 20 commits. The first commit on main is P, and
steps 3 and 4 judge it unchanged. The pick's bytes are not compared here: `tag-is-on-main`, which
this job needs, ran main's release-branch check over the branch, which refuses anything after P but
byte-exact cherry-picks of main and the metadata-only release commit.

Step 5: community-pg runs after merge, so a pick's own merge may never have passed it, and a later
run passing may only mean a later fix the branch did not pick. So for each pick's source, the FIRST
completed push or canary run of `test.yml` on main that held it (`compare <source>...<run head>`
reads ahead or identical; newest first among the latest 100, not a bisect, not cancelled or
skipped) must have passed `community-pg`. No such run yet refuses until one runs; every one of the
100 holding it refuses, because the first is out of sight; a flaky first run can be re-run. This
is stricter than `release-gate.sh`, which holds only P.

A tag with no picks takes the same path as before: v0.154.0's tag still prints
`PASS 49671678807 (on d0b4aadeff9c…, the parent of release commit 058d3a075b12…)` (live, read-only,
Dec 16). A scratch copy with a made-up pick of d0b4aadeff9c (a real main commit) found run
49671678807, the push run at that commit, as its first test and passed (live, read-only). The
fixture suite `scripts/test-community-pg-green.sh` adds 30 rows for picks: pass; a pick whose
first run failed while a later run passed (refused); cancelled and bisect runs skipped; not yet
tested; first run out of sight; P's own failing run; a commit with no or two pick lines or two
parents; more than 20 commits; five unreadable reads. On #5734's script the passing rows fail, and
taking the newest holding run instead of the first fails the refused row.

Left out: no run tests P plus the picks together; each pick's first test on main passed, the bar
every other merge meets.

Evaluate after the first release that carries a cherry-pick: community-pg-green passes once main's
first run past the pick has passed, and its `community-release-vX.Y.Z.json` is on the GitHub release.
Revert if it ever passes a branch commit that main's release-branch check refused.
