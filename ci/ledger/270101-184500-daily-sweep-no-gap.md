---
id: 270101-184500
title: The daily sweep picks up where the last one stopped
kind: hygiene
status: proposed
actor: agent
gates: [wf.review-daily-sweep.sweep]
prs: []
ratchet-release: []
field-changes: []
---

Each sweep listed what merged since the newest release commit. A PR merged after one day's sweep and
before the next release commit was on no list. These PRs had passed every required check before they
merged; only the after-merge read missed them.

`daily-sweep.sh since` now starts from the release, or an hour before the last sweep of an earlier
release when that is older. The hour covers GitHub's search index running behind. This release's own
issue doesn't count, because each run rewrites it: counting it would drop the recovered PRs on day two.

Baseline: 17 PRs merged between the Dec 31 sweep and v0.169.2 were on no sweep's list.
Target: 0 merged PRs between two sweeps that neither lists.
Evaluate: Jan 8, over the sweeps since this merged.
Pinned in `scripts/test-daily-sweep.sh`. Revert if a sweep fails to open or lists a whole earlier window again.
