---
id: 261215-221500
title: the daily release accepts a hand release tagged on a later main commit
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The first keyless npm publish is blocked: every `daily-release` cut refuses with "tag v0.153.3 is
at 4406287388bf, which is not the commit that made VERSION read 0.153.3". The 0.153.3 release by
hand landed its `chore(release)` commit (#5688), then a changelog fix (#5710), and tagged the fix.
The release tags ruleset forbids moving a tag, so no cut can ever start from 0.153.3 as written.

`scripts/release/daily-release-previous.sh` now accepts that shape, and only that shape: the tag's
commit T is on main, its VERSION reads the npm version, and the newest commit at or before T that
changed VERSION is a one-parent commit that made it read that version. VERSION therefore read the
released version, unchanged, from the release commit to T. A tag off main, a VERSION change that
was not the release's, and a tag that is not the tip of an existing `release/vX.Y.Z` still refuse.
Nothing else reads PREVIOUS differently: the cut's commit list is `vX.Y.Z..P` as before.
`scripts/test-daily-release-cut.sh` covers it (eight new rows; the old "parent already reads it"
row now takes the new path).

Baseline: `daily-release` dispatched with `action=cut` refuses at `facts` (run 49660027871).
Target: the same dispatch decides CUT at P, and the release publishes through Release Publish.
Evaluate: at the next cut after this merges.

Revert if a cut starts from a tag that names a commit whose VERSION a later commit changed.
