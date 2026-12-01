---
id: 261130-120247
title: The daily sweep starts from the highest published release, not GitHub's Latest flag
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`daily-sweep.yml` read `releases/latest` to find where the day's review list starts. Latest follows
the desktop app and can lag the release: v0.143.0 reached npm on Nov 29 but stayed not Latest
because its desktop build was skipped, so the sweep kept listing everything merged since v0.141.0,
including the work that had shipped in 0.143.0.

It now takes the highest published, non-prerelease vX.Y.Z from the releases list, and starts from
that release's `created_at` instead of `published_at`, so a release published days after its cut
(a late desktop build) does not drop the merges in between. No gate changes: hygiene.

Baseline: from Nov 29 to the fix, the sweep issue was titled "merged since v0.141.0" and listed
0.143.0's work again.
Target: the sweep issue names the highest published version within a day of each release.
Evaluate: the day after the 0.144.0 release.

Revert if the sweep picks a version that is not on npm (a published GitHub release without an npm
publish), or errors where the old lookup worked.
