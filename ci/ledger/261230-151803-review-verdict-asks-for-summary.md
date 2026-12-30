---
id: 261230-151803
title: The review helper asks once for a missing summary before it posts the Security verdict
kind: experiment
status: active
actor: agent
gates: [wf.claude-code-review.review]
prs: []
hypothesis:
  metric: review-completes
  slo: review-completes
  baseline: 0.9687
  baseline_source: 'ci-steward latest.json on 2026-12-30: share 0.9687 over 702 head commits, 2026-12-23 to 12-29'
  target: 0.98
  after_days: 14
ratchet-release: []
field-changes: []
---

Some automated reviews finish, post the Security verdict and never post the review summary. The check
goes red with "reported success but never posted a verdict", and `review-redispatch` runs the whole
review again later. That comment was posted 84 times from Dec 16 to 15:00Z on Dec 30, five of them on
Dec 30 (#6553, #6554, #6566, #6567, #6570). All five runs had at least one refused tool call, and two
of them said they had posted the summary. The likely cause is a refused `summary` call that the
reviewer did not retry. The action hides the session's output, so this is not proven.

**The change:** `scripts/review-gh.sh` notes when a summary with a severity tally is
posted, the same pattern the workflow looks for. A `security-verdict` with no such summary for this head is refused once, with what to do about it. The second call always goes through,
because `pr-gates` needs the verdict and must not wait on a summary the reviewer cannot post. If the
note cannot be written, nothing is refused.

**Read it** 14 days after the merge, and count the "never posted a verdict" comments for the same
window. If they do not fall, the summary call is being refused every time: record which command was
refused before changing anything else.

**Revert** if a review ends without a Security verdict because of this refusal.
