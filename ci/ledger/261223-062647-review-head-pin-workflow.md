---
id: 261223-062647
title: each review run reviews one fixed head
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.claude-code-review.review
prs: []
hypothesis:
  metric: tracked.review-head-mismatch
  baseline: 0
  baseline_source: 'Before this change a dispatched review checked out `refs/pull/N/head` and left `REVIEW_HEAD_SHA` empty, so the helper read the PR head again later. The checkout and the verdict each read the head at a different moment. No mismatch has been seen; this entry tracks that it stays at zero.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The second half of the review head pin (the first half changes `scripts/review-gh.sh` and
`claude.yml`). This one changes `.github/workflows/claude-code-review.yml` only.

"Resolve target PR" now outputs `head`, the one commit this run reviews. On `pull_request` it is
the event's head SHA. On `workflow_dispatch` it is the PR's `headRefOid`, read in the same
`gh pr view` call as the fork check. The step fails unless the value is exactly 40 lowercase hex
characters, and a failed `gh` read fails the step instead of reaching the fork branch.

The dispatch checkout uses that commit as its `ref:` instead of `refs/pull/N/head`; the
`pull_request` checkout keeps its default. `REVIEW_HEAD_SHA` in the `&review-env` block is
`steps.target.outputs.head` on both triggers, so the second-credential attempt gets it too through
the alias.

Measured by hand (`tracked.review-head-mismatch`, new here) at a reading on 2027-01-06: on every
dispatched review in the window, the commit checked out and the commit named in the Security
verdict are the same. Revert if a dispatched review fails at "Resolve target PR" for a PR whose
head GitHub reports normally.
