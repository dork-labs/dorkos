---
id: 261215-203145
title: The cloud review runs its helper on the daily release's own bot PRs
kind: incident-fix
status: proposed
actor: agent
gates: [wf.claude-code-review.review, wf.pr-gates.pr-gates]
prs: []
hypothesis:
  metric: review-completes
  baseline: 0
  baseline_source: "Dec 15 2026: the v0.154.0 release PR #5730 (run 49688539432) and its back-merge #5732 (run 49701313652), both opened by dorkos-merge-tail[bot], posted no verdict. The action's restrict_untrusted_prs denied every review-gh.sh call (permission_denials_count 3 and 4), so pr-gates stayed red and the back-merge needed a hand sign. Baseline 0 is the share of those release bot PR heads whose first review posted a verdict (0 of 2)."
  target: 1
  after_days: 7
ratchet-release: []
field-changes: []
---

A review-workflow change for Security to read: `scripts/ci/review-release-pr-trust.sh` (now on the
Security path list) and its use in `.github/workflows/claude-code-review.yml`.

`anthropics/claude-code-action` denies `Bash(bash:*)` and other "runs code from the checkout" commands
on a PR whose author it can't confirm has write access, and it never trusts a `[bot]` author. The
reviewer's one Bash grant is `bash <runner.temp>/trusted/review-gh.sh`, so on the merge-tail app's
release PRs no helper call ran and no verdict was posted.

The review now runs with `restrict_untrusted_prs: false` only when main's copy of the script answers
`true`: the PR author is exactly `dorkos-merge-tail[bot]`, the head repository is this one, and
either `release-commit/vX.Y.Z` targets `release/vX.Y.Z` (same version) or `release-backmerge/vX.Y.Z`
targets `main`. Every other PR keeps the restriction. No grant is added: the allow-list still has one
Bash entry, main's helper. Dispatch runs are untouched (the action never restricts them).
`scripts/test-review-release-pr-trust.sh` pins the rule (38 cases) and the workflow wiring (6 checks); the
second attempt reuses the input by alias, which `test-review-classifier.sh` pins.

Evaluate on 2026-12-22: the next daily release's release-commit and back-merge PRs each got a review
verdict without a hand sign. Revert if the restriction is ever lifted on any other PR.
