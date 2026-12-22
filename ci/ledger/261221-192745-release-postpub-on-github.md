---
id: 261221-192745
title: QA's post-publish check runs on GitHub after each release and records its verdict on the release-ok issue
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-postpub.due
  - wf.release-postpub.check
  - wf.release-postpub.record
prs: []
hypothesis:
  metric: tracked.release-postpub-verdict-minutes
  baseline: 840
  baseline_source: "v0.158.0 (Dec 21 2026): QA's post-publish check (scripts/release-qa/postpub.sh) ran only by hand, behind a local watcher that timed out, so the release sat about 14 hours with no post-publish verdict."
  target: 120
  after_days: 14
ratchet-release: []
field-changes: []
---

Every release from now gets a post-publish verdict on its release-ok issue within
2 hours of publish, with no hand run.

- New `release-postpub.yml`: `due` reads GitHub's releases/latest fresh (never
  the event payload; tag exactly vX.Y.Z), and goes on only while it is under 24
  hours old, has no PASS yet, and npm's `latest` dorkos is the same version
  (else the older release would fail its npm row for nothing). `check` runs
  QA's `postpub.sh` from main with read-only contents, actions and attestations;
  exit 3 (a publish run still going) stays green for a later wake. A pass or
  fail uploads a marker artifact (`release-postpub-vX.Y.Z-pass` or `-fail`),
  so the verdict is recorded with no issue. `record`, with issues write only
  and no checkout, comments on the release-ok issue `QA GO needed: vX.Y.Z at
  <P>` one PASS, or one FAIL per distinct set of failing rows, found again by
  a hidden `dorkos-postpub v1` marker on a line of its own.
- A release that reaches 24 hours with no verdict at all (no marker artifact,
  no marker comment) turns the next run red: "vX.Y.Z was not checked within
  24 h". A missed check is never a quiet skip.
- Wakes: `release: published`, each of the five publish workflows completing
  (Release Publish, Desktop Release, Publish Docker Image, Update Homebrew
  Formula, Publish Community Image), an hourly net at :43, and a hand dispatch
  on main.
- Cost: once a release has a PASS, every wake is one `due` job of seconds,
  issue or not. While it has none, the hourly net runs the full check (1 to 3
  minutes) at most hourly until the first verdict, then on a FAIL at most every
  6 hours; a publish workflow finishing or a hand run always re-checks at once.
  Worst case, a release failing for its whole first day: about 4 full checks
  from the net plus one per publish event.
- Logic is in `scripts/release/release-postpub.sh`; fixtures in
  `scripts/test-release-postpub.sh`.
- Follow-up 261221-203718: a verdict whose comment `record` failed to post is
  posted later from the stored marker, and each comment names the tag's commit.

Measure: on the next 5 releases, minutes from published_at to the first
release-postpub comment on the release-ok issue (target under 120 on every one),
and hand runs of postpub.sh (target 0).

Revert if the record job posts more than one comment per distinct state on any
issue, if a FAIL proves to be the wiring rather than the release, or if the
workflow runs more than about 10 full checks for one release.
