---
id: 261223-150300
title: The release gate accepts exact auto-reverts the way pr-gates does
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.release-publish.gate
prs: []
hypothesis:
  metric: tracked.merged-to-released
  baseline: 17
  baseline_source: 'v0.159.0, Dec 22 2026: its 31 merges (v0.158.1...v0.159.0, committer dates) have a median of 02:23Z and the release published at 18:58Z, about 17 h; read by hand. v0.160.0 then could not cut: daily-release plan runs 51328202122 and 51346590480 refused every candidate with "Security has not reviewed #6015, #5986 at the merged head", two exact auto-reverts by the merge-tail app, so the 94 merges since v0.159.0 waited on a hand RELEASE-OK.'
  target: 24
  after_days: 14
ratchet-release: []
field-changes: []
---

A release whose range holds exact auto-reverts cuts, tags and publishes with no hand
RELEASE-OK from Security.

`scripts/pr-gates-check.sh` lets the merge-tail app's auto-revert PR merge with no Security
sign-off once `scripts/ci/exact-revert-check.sh` proves it an exact revert (DOR-5122). Rule 4
of `scripts/release-gate.sh` (Security read every merge since the previous release) had no
such pass, so after any auto-revert every release refused until Security posted a RELEASE-OK
by hand.

- `scripts/ci/exact-revert-check.sh` takes an optional third argument, the PR's merge commit
  M. With it, the PR must have merged with M as its merge commit, M must be on main with one
  parent, reverting S on M^ must give exactly M's tree, and M's change must be line for line
  the inverse of S's (no context, line numbers and blob ids aside). So the check holds at the
  commit on main, not only at the PR head. pr-gates calls it with two arguments, unchanged.
- `scripts/release-gate.sh` asks it, for a merge with no verdict and no signed review whose
  PR is the app's `auto-revert/<sha12>` branch in this repository. It runs main's copy, read
  through the contents API at the main head the facts compared, as it reads the signers and
  the required-workflows module; no checkout needs the file. Only exit 0 with the one line
  naming this head and this squash counts. The reverted commit S must be in P's history and
  either a merge in the range that Security reviewed itself (by sha and PR number) or in the
  previous release's history. A revert of an unreviewed commit, or of another revert, still
  refuses. Any failed read refuses and names the PR. pr-gates and CHECKED still apply.
- `scripts/daily-release.sh pick` (and a dispatch's `p`) asked the gate with the previous
  release's version, so the gate read the range since the release before that (123 merges
  since v0.158.1 instead of 92 since v0.159.0 at P ebf1f7e9), and a RELEASE-OK had to name
  v0.159.0 while TAG and Release Publish asked for v0.160.0. It now asks with the version the
  cut makes: a dispatch's version, else the next minor, and the next patch when only a
  RELEASE-OK for the minor could lift the refusal.

Pinned in `scripts/test-release-gate.sh` (343 to 381 checks), `scripts/test-exact-revert-check.sh`
(49 to 64), `scripts/test-daily-release.sh` (534 to 541) and `scripts/test-daily-release-inputs.sh`
(161 to 162). Without the fix, 27 release-gate checks and 5 daily-release checks fail. Read-only
against the live repository, the patched gate at v0.160.0 passes #6015 and #5986 as exact
reverts of #5995 and #5973 (both reviewed in the range) and refuses P ebf1f7e9 only for QA's GO,
so the cut can take it; `pick 0.159.0` returns P f06ec43a with no RELEASE-OK.

Evaluate on the next releases whose range holds an auto-revert. Revert if a merge that is not
the app's exact revert passes rule 4 through this path, or if a release with an auto-revert in
its range still waits on a hand RELEASE-OK.
