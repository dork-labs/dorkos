---
id: 270101-184240
title: auto-revert tests the parent commit again before it reverts a merge
kind: hygiene
status: proposed
actor: agent
gates:
  [
    wf.ci-auto-revert.decide,
    wf.ci-auto-revert.report,
    wf.ci-auto-revert.revert,
    wf.ci-after-merge-alert.alert,
  ]
prs: []
hypothesis:
  metric: tracked.reverts-on-old-pass
  baseline: 2
  baseline_source: 'Every revert this path opened from Dec 2 2026 to Jan 1 2027: #5156 (docs-openapi-check, #5150) and #5775 (CLI Smoke Test, #5770). The script then read only the earlier result of the parent and re-ran nothing there. Neither is known to be a wrong revert; the wrong one of Jan 1 (#6680) came through the bisect.'
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

270101-172819 gave the rolling bisect this rule and left out this path, for the workflows that run once per merge. It
took the parent's earlier pass as proof, so a date, a service or a runner image that changed in between would be blamed
on the newest merge.

Now the first failure re-runs the failed jobs and, while main has not moved on, the parent's run too. Only a parent
attempt that started after the first failure ended counts. It passes: revert, as before. It fails: nothing is reverted,
and the failure issues say that no merge can be blamed. No answer: no revert. `decide` waits up to 90 minutes for it.

Two things follow from re-running an older commit. `ci-after-merge-alert.yml` says nothing for a re-run when main has a
newer push run, or the parent's pass would close the issue the failing commit just opened. And `ci-auto-revert.yml` has
one concurrency group per run instead of per commit, since GitHub drops all but the newest waiting run of a group.

Cost: one run of the parent per first failure. In the nine days to Jan 1 these seven workflows failed 4 times in about
2,800 push runs. desktop-smoke queues its runs on main, so there the parent's answer comes up to an hour later, and a
revert is skipped if main moves on first, which was already the rule.

Revert if a right revert is lost to the wait, or if an issue stays open on a green main because a re-run was ignored.
