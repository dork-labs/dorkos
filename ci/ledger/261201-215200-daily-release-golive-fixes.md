---
id: 261201-215200
title: A cut that stops part way recovers, the Chromium age check runs in the daily plan, and PREVIOUS comes from npm and its tag
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.cut
prs: []
ratchet-release: []
field-changes: []
---

DOR-5123 go-live items, all three before `DAILY_RELEASE_LIVE=on` (plan-one-release-path, Decisions,
Dec 1; Security t2d ruled on G1 and G3).

**Baseline.** A cut that failed after `release/vX.Y.Z` was created could not be recovered: `cut`
created the branch at P first, so a failed commit or PR left it there, `decide` waited on it every
run, and ruleset 28473753 forbids deleting `release/*`. The Chromium age check (DOR-3876, a
Security condition) ran only in `/system:release`. PREVIOUS came from GitHub's Latest release, so a
held desktop draft stopped every cut with "a release by hand is in progress".

**Change.**

- **G1.** The cut job runs `daily-release.sh cut` (`scripts/release/daily-release-cut.sh`). It
  writes the release commit onto `release-commit/vX.Y.Z` first, deleting one an earlier attempt left
  when no PR is open from it (no ruleset covers `release-commit/*`). Only then does it create
  `release/vX.Y.Z` at P, and then it opens the PR. A `release/vX.Y.Z` at a main commit with no
  release PR is `RESUME X.Y.Z P`: the hold and PREVIOUS apply, the gate must still ship P (`pin`),
  the plan must come to X.Y.Z, and the cut job redoes the commit and the PR.
- **G2.** The plan job runs main's `chromium-age.ts --pin-file` on P's pin after the plan. Exit 1
  refuses the cut (plan exit 4), and exit 2 or any other exit refuses it with its own reason (plan
  exit 5). The job's permissions are unchanged.
- **G3.** PREVIOUS is npm's `latest` for dorkos. The cut is refused when tag v<latest> is missing,
  when a newer vX.Y.Z tag exists, or when the tag is not that release's commit: one parent, VERSION
  <latest> there and something else in its parent, and the tip of `release/v<latest>` when that
  branch exists. Latest is no longer read.

**Target.** Each is covered by rows in `scripts/test-daily-release-cut.sh`: a stop after the commit
and a stop after the branch, each followed by a re-run that recovers; Chromium exits 0, 1, 2 and
others; Latest a draft, older or missing; a missing tag, a newer tag, a tag on the wrong commit,
and agreement. Each new rule was broken by hand and a row failed.

Revert if a cut ever creates `release/vX.Y.Z` before its release commit exists, deletes a ref other
than `release-commit/vX.Y.Z`, or cuts when chromium-age.ts did not exit 0.
