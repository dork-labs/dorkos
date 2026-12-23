---
id: 261223-060743
title: Each review run reviews one fixed head; @claude replies post with the job token
kind: hygiene
status: active
actor: agent
gates:
  - wf.claude-code-review.review
  - wf.claude.claude
prs: []
ratchet-release: []
field-changes: []
---

Hypothesis: each review run reviews one fixed head; @claude replies post with
the job token.

Changed: "Resolve target PR" in `claude-code-review.yml` reads the head commit
once (the event's head on `pull_request`, the PR's `headRefOid` on a dispatch)
and checks it is 40 hex characters. The dispatch checkout and
`REVIEW_HEAD_SHA` both use that commit, so the checkout no longer follows
`refs/pull/N/head`. `scripts/review-gh.sh` gains `head_unmoved`: when
`REVIEW_HEAD_SHA` is set, `diff`, `view`, `summary`, `inline` and `security-verdict`
first check the PR's head is still that commit, and stop with exit 2 when it
is not; the new head gets its own run. `claude.yml` passes this job's
`GITHUB_TOKEN` to the action and drops `id-token: write`, so @claude replies
post as `github-actions[bot]`. Tests in `test-review-classifier.sh`,
`test-review-mode.sh` and `test-security-findings.sh` cover the new checks.

Measured: a review run whose PR head moves mid-run posts nothing about the old
head (the run ends with the helper's "head ... is now" message), and the next
push's run reviews the new head. @claude replies on a PR show as
`github-actions[bot]`.

Side effect: a push made by @claude no longer starts CI by itself, because a
`GITHUB_TOKEN` push starts no workflow. Push again, or add a label, to run CI
on it.

No required check, deadline, shard, retry or coverage rule changes. Revert by
reverting this PR's workflow and script changes together.
