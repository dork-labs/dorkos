---
id: 261223-060743
title: The review helper checks the reviewed head; @claude replies post with the job token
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
the job token. This change pins the head in the review helper and in
`claude.yml`. The review workflow's own head pin follows in a separate PR.

Changed: `scripts/review-gh.sh` gains `head_unmoved`: when `REVIEW_HEAD_SHA`
is set, `diff`, `view`, `summary`, `inline` and `security-verdict` first check
the PR's head is still that commit, and stop with exit 2 when it is not; the
new head gets its own run. The review workflow already sets `REVIEW_HEAD_SHA`
on `pull_request`; on a dispatch it is empty until the follow-up PR, and the
helper checks nothing there, as before. `claude.yml` passes this job's
`GITHUB_TOKEN` to the action and drops `id-token: write`, so @claude replies
post as `github-actions[bot]`. Tests in `test-review-classifier.sh`,
`test-review-mode.sh` and `test-security-findings.sh` cover the new checks.

The review job (`wf.claude-code-review.review`) stays listed: its workflow
file is unchanged here, but the job runs main's copy of the helper, so what
it does changes once this merges.

Measured: a `pull_request` review run whose PR head moves mid-run posts
nothing about the old head (the run ends with the helper's "head ... is now"
message), and the next push's run reviews the new head. @claude replies on a
PR show as `github-actions[bot]`.

Side effect: a push made by @claude no longer starts CI by itself, because a
`GITHUB_TOKEN` push starts no workflow. Push again, or add a label, to run CI
on it.

No required check, deadline, shard, retry or coverage rule changes. Revert by
reverting this PR's script and workflow changes together.
