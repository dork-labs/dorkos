---
id: 261130-120620
title: Release watch tracks surfaces still owed after a release, and checks GitHub's Latest release
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

v0.143.0 (Nov 29) reached npm with its desktop, Docker and Homebrew steps skipped by the release
brief. `release-watch.yml` saw all of it: `download/mac`, `docker` and `homebrew` were behind on
every hourly watch. But while `RELEASE_WATCH_SURFACES` is `pending`, a surface that is only behind
was a `skip` with a notice, so nothing tracked the skipped steps. GitHub's Latest release, which the
desktop updater follows, stayed on v0.141.0 and no check looked at it.

Now, 180 minutes after the npm publish, a surface that is still behind is `owed` (with `daily` it
still fails). Every owed check goes in one issue per version, "Release watch: vX.Y.Z still owes
surfaces", labelled release-watch, which each watch rewrites (no comment per run) and closes when
nothing is owed, or as superseded when a newer version is watched. Owed never turns the run red. A
new check, `github/latest`, passes when Latest is the version or newer and is behind otherwise; an
unreadable Latest is a skip. `download/windows` is a skip only when the release has a macOS
installer but no `.exe`; with no desktop assets at all it is behind too. `/system:release` 6.11b
now says how to defer these steps (publish not Latest) and catch up. No gate or required check
changes: hygiene.

Baseline: v0.143.0's skipped desktop, Docker and Homebrew steps were in no issue, ticket or check
result other than skips; Dorian found it from GitHub's front page a day later.
Target: a release that defers any of them gets a "still owes surfaces" issue within the watch's
first 4 hours, and the issue closes when the steps are done or a newer release is watched.
Evaluate: at the next release whose extras are deferred, or Dec 14 if none is.

Revert if the owed issue opens for a release that shipped every surface (a false behind), or
re-opens or comments on every hourly watch.
