---
id: 261221-213000
title: The /compare freshness check moves from the PR suite to the daily sweep
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.review-daily-sweep.comparison-freshness
prs: []
ratchet-release: []
field-changes: []
---

`comparisons.test.ts` failed any page whose `lastVerified` was more than 120 days
before `Date.now()`. Twenty of the 23 pages say 2026-08-24, so on Dec 21-22 2026
every PR that ran the site tests went red with no code change (first hit #5834).
The PR suite now checks only that each date is real and not in the future (#5959).

The age check is `apps/site/scripts/comparison-freshness.mjs`, plain Node that
reads `comparisons.ts` as text, so the job needs no install. A new
`comparison-freshness` job in daily-sweep.yml, on the sweep's slot, keeps one
issue labelled comparison-freshness listing the stale pages for marketing, and
closes it once none are. `scripts/__tests__/comparison-freshness.test.ts` pins
what the script reads to the real catalog, under fixed dates, so a reshaped file
fails a PR instead of the job quietly finding nothing.

Revert if the job fails to open the issue on a day pages are stale, or if the
issue stays open after every page is re-verified.
