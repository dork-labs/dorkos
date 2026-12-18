---
id: 261216-123716
title: Release watch opens an issue when a release-surface workflow run fails
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

v0.154.0's `publish-community.yml` run failed (run 49690395707), and `release-watch.yml` opened no
issue. The watch checks what shipped (npx, `npm view`, the `ghcr.io/dork-labs/dorkos` image,
Homebrew, the download links, GitHub's Latest release) and never read the release-surface workflow
runs. So a failed run of a surface it does not probe (the Community image, the native browser
artifact) went unseen, and a failed `publish-docker.yml` showed only as "owed" after 180 minutes.

A new check, `runs` (`scripts/release-watch-runs.sh`, sourced by `release-watch.sh`), reads the
newest run of each release-surface workflow for vX.Y.Z and reports `runs/<surface>`:
`publish-community.yml` (the vX.Y.Z tag push), `browser-native-release-artifact.yml` (dispatched on
the vX.Y.Z ref), and `publish-docker.yml`, `desktop-release.yml` and `update-homebrew.yml` (dispatched
on main, matched by run title "<name> vX.Y.Z"; a desktop rehearsal never counts).
`update-homebrew.yml` gains `run-name: Update Homebrew Formula ${{ inputs.tag }}` so its run can be
tied to a version at all; before that its title named no tag. `failure`, `timed_out` and
`startup_failure` fail; `success` passes; a run in progress, cancelled or skipped is a skip; no run
yet is behind (skip within the grace, then owed, or fail with `RELEASE_WATCH_SURFACES=daily`). The
newest run wins, so a later good run clears an earlier failure. `report` already groups by the id's
prefix, so a failing run opens ONE issue, "Release watch: vX.Y.Z runs fails", and closes it once
every run passes. The `surfaces` job gains `actions: read`, and every job's sparse checkout takes the
new file. Details are public: workflow names, conclusions and run links only.

`scripts/test-release-watch-runs.sh` (39 rows): a failed community run fails with its link;
success passes; failure then a newer success passes and the reverse fails; timed_out and
startup_failure fail; a rehearsal, another version's title or another tag's push is not the run; no
run is a skip in the grace, owed after it and a fail with `daily`; in progress, cancelled and
unreadable are skips; `report` opens one "runs fails" issue; the run titles and the tag trigger the
check reads are pinned to the workflow files. No gate or required check changes: hygiene.

A "runs fails" issue says to re-run the failed run or dispatch its workflow again, not to roll back:
npm's release is not at fault. "Newest" sorts by `run_started_at` (then `created_at`), because a
re-run keeps its `created_at`. The "still owes" issue also says how to catch up a missing native
artifact run, and that a missing Community run needs a person (that workflow has no dispatch).

Known once, right after merge: a release already being watched had its Homebrew run titled without
its tag, so `runs/homebrew` shows owed for that one version. Harmless while
`RELEASE_WATCH_SURFACES` is `pending` (owed never turns the run red).

Baseline: v0.154.0's failed Community image run opened no release-watch issue.
Target: every failed release-surface workflow run for a published version opens a release-watch
issue within one watch (at most 1 hour), and the issue closes when a newer run of it passes.
Evaluate: at the next release with a failed surface run, or Jan 15 if none fails.

Revert if a `runs` issue opens for a version whose surface runs all passed (a wrong run matched), or
if the check turns a watch red for a run that belongs to another version.
