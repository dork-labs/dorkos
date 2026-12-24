---
id: 261224-042136
title: A superseded cancelled run of a required check no longer parks a PR
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.changelog-fragment-check.fragment-present
  - wf.changelog-fragment-check.no-fragment-under-skip-label
  - wf.queue-reentry.sweep
prs: [6176]
hypothesis:
  metric: tracked.expected-context-blocks
  baseline: 1
  baseline_source: '2026-12-24 ~04:10Z: #6169 (head cc0d709) sat green with auto-merge on, and the queue-reentry enqueue was refused with "2 of 16 required status checks are expected". Its changelog-fragment-check run 51492157095, the newest of five at that head, was cancelled before any job. #6119 and #6165 also carried cancelled runs of the same checks, but their newest run passed; they are held by real red `test` and `typecheck` runs instead. gh run list --workflow changelog-fragment-check.yml --status cancelled --limit 100 reached back only to 2026-12-20; 11 of the newest 60 had no job.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

GitHub reads a required check from the newest run of its workflow at the head. When
that run is cancelled before any job starts, the check reads "expected" and the pull
request cannot queue, however many older runs passed. The concurrency group in
`changelog-fragment-check.yml` still let `opened`, `synchronize` and `skip-changelog`
label events cancel each other (ledger 261120-201356 kept them shared). `scripts/open-pr.sh`
already passes its labels at creation, but GitHub's create call takes no labels, so gh
adds them in a second call. Each label still fires a `labeled` event in the same second
as `opened` (#6169 had `opened` and four `labeled`), and GitHub does not settle a group in
the order it created the runs. No change to `open-pr.sh` can stop those events. Older runs that are cancelled or
red do not block: #6029 and #6130 merged with both kinds at their head. Only an empty
newest run does. The local arm script that used to re-run one was retired.

Changes:

1. `changelog-fragment-check.yml`: every run gets its own group and nothing is
   cancelled. `cancel-in-progress: false` with the shared group would not be enough,
   because a group still cancels a waiting run when a newer one arrives. Cost: a push
   burst runs each run to the end, about a minute each (p95 0.70 min).
2. `scripts/queue-reentry.sh`: before its stuck-green enqueue, the sweep looks for a
   required check whose workflow's newest run on the head finished CANCELLED with no
   other result, while an older run of that workflow passed it, and every other
   required check is green. It re-runs that run once. Only attempt 1 is re-run, and a
   re-run makes it attempt 2. At most 3 a sweep. The call uses the job's GITHUB_TOKEN
   with `actions: write`, because the merge-tail app has no Actions access. A `pr`
   dispatch input limits a sweep to one pull request.

The metric is read by hand, from `cancelled-run rerun failed` and `stuck-green enqueue
failed` warning lines and from room reports, so a person writes this verdict on
2027-01-07.

Revert the workflow half if label edits measurably add to the Actions queue. Revert the
re-run half if a re-run ever turns a PR red that was green, or re-runs a run twice.
