---
id: 261201-121013
title: A back-merge PR that conflicts with main is closed and redone, not left to stall the release
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.advance
prs: []
hypothesis:
  metric: tracked.merged-to-released
  baseline: 14.2
  baseline_source: 'Ledger 261124-132333: the last 7 releases, v0.136.0 to v0.141.0 (Nov 18-23), p50 from main merge to npm publish of the first release containing it.'
  target: 13
  after_days: 30
ratchet-release: []
field-changes: []
---

DOR-5574, same family as 261124-132333 and 261201-024639. The BACKMERGE step opens a PR from
`release-backmerge/vX.Y.Z` to main with auto-merge. If main changes a line that PR changes while it
waits, the PR conflicts. A bot opened it, so nobody is assigned; `backmerge.ts` only reuses an
identical branch and never moves one; and the plan WAITs while a back-merge PR is open. Main's
VERSION never moves, so no daily cut starts, and nothing says why.

Now `facts` reads GitHub's `mergeable` for the open back-merge PR the merge-tail app opened (head ref
exactly `release-backmerge/vX.Y.Z` for the plan's version, head repository id equal to this
repository's, base main). `decide` says `REBACKMERGE X.Y.Z` only for CONFLICTING (MERGEABLE and
UNKNOWN still wait), never on a rehearsal. The `advance` job, live only, mints a token with
pull-requests and contents write; `scripts/daily-release.sh rebackmerge` re-reads the PR, closes it
with a fixed comment and deletes exactly `refs/heads/release-backmerge/vX.Y.Z`. The next run sees no
back-merge PR and decides BACKMERGE onto main's new tip. When two or more of the app's back-merge PRs
for the version are already closed unmerged, it closes nothing and opens the existing "Release
back-merge vX.Y.Z needs a hand" issue. Fixtures: `scripts/test-daily-release-rebackmerge.sh`.

Revert if the step ever closes a PR that is not the app's back-merge PR for the version in flight,
deletes any other ref, or closes a third back-merge PR for one version.
