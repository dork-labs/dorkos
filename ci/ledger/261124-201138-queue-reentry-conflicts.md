---
id: 261124-201138
title: a PR waiting on auto-merge that conflicts with main gets told why nothing runs
kind: incident-fix
status: active
actor: agent
gates:
  - wf.queue-reentry.sweep
prs: [4322]
hypothesis:
  metric: tracked.conflict-untold
  baseline: 2
  baseline_source: 'scripts/queue-reentry.sh sweep --dry-run against dork-labs/dorkos, 2026-11-24 20:10Z, with this change: 22 open PRs, 2 with auto-merge on and CONFLICTING and no note (#4293, #4296; #4296 had sat over two hours), 3 more with mergeability not yet computed'
  target: 0
  after_days: 7
ratchet-release: []
field-changes: []
---

A PR that conflicts with `main` starts no `pull_request` runs (GitHub has no merge commit to test), so it
gets no checks, no review and no Security verdict, `pr-gates` cannot pass, and nothing tells the author.
On 11-24 #4296 sat over two hours like that; an agent added `re-review` and nothing happened.

The change extends the queue-reentry sweep (entry 261124-152032): every open, non-draft PR into `main`
with auto-merge on whose mergeability is CONFLICTING gets one comment per head saying no checks or review
run until it merges with `main`, and to merge `main` (not rebase) and push. It uses the ejection note's
marker, so one head never gets both notes. Held PRs are skipped, UNKNOWN mergeability waits for a later
sweep, and it reads from the one paginated list query, plus one comments read per such PR. It never turns
auto-merge on or off.

Measured by hand with the sweep's own dry run (`tracked.conflict-untold`, new here): at any reading after
a sweep, no PR with auto-merge on should be conflicting without the note. Revert if it comments on a PR
that merges cleanly, or an author gets the same note twice on one head.

## Evaluation, Dec 16

Verdict (`ci-steward-data:verdicts/261124-201138.json`, computed 2026-12-03): **inconclusive**,
listing 261125-005206 and 261201-134200 as confounders, but with no data: n=0 in both windows.
`tracked.conflict-untold` is read by hand with the sweep's dry run, and no reading was recorded.
Target 0 (ledger baseline 2).

Decision: keep (`status: active`, PR #4322); not evaluated. Take a hand reading by Dec 23.
