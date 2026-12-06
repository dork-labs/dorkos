---
id: 261205-042159
title: Retry real cloud review failures hidden by a skipped check
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.review-redispatch.redispatch
  - wf.claude-code-review.review
prs: []
hypothesis:
  metric: gate.wf.claude-code-review.review.failure_rate@pull_request
  baseline: 0.0684
  baseline_source: 'Dec 3 UTC, 8 failures among 117 finished non-skipped review jobs in ci-steward-data 06122b53:snapshots/2026-12-03.json. The workflow has one job. A direct GitHub Actions API count on the same day independently returned 8 failure, 109 success and 187 skipped.'
  target: 0.06
  after_days: 14
ratchet-release: []
field-changes: []
---

A skipped run for the current head can replace the visible review result of a
failed run. The scheduled scan and its classifier then overlook the failed
run even once its cooldown is over. On Dec 5 UTC this affected three of 16
auto-merge PRs in the runtime parity work (#5192, #5217 and #5224).

The review failure rate should fall when ordinary retries recover reviews that
would otherwise remain failed. The review service must be available for those
retries to finish. Check the mechanism separately by replaying the three
recorded heads at the first corresponding eligible time. Each should request
an ordinary review. A skipped run alone, a newer successful review, or an
active review still requests nothing.

The normal reviewer still posts the verdict for the required gate. Cooldown,
attempt ceilings, opt-out labels and permissions stay governed by their
existing rules. Revert if a tick requests a review without a current-head
failed attempt, requests another review while one is active, exceeds the
existing attempt cap, or fails to complete within its existing job timeout.
