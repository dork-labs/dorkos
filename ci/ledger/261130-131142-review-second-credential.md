---
id: 261130-131142
title: The cloud review runs again on a second credential when the first is out of usage
kind: hygiene
status: proposed
actor: agent
gates: [wf.claude-code-review.review, wf.pr-gates.pr-gates]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5189, decision 261124-174220. The cloud Claude review, whose Security lens is the cloud half of
`pr-gates`, runs on one subscription sign-in (`CLAUDE_CODE_OAUTH_TOKEN`). On Nov 23-24 that account
hit its weekly limit, no PR got a `security-verdict` for hours, and the redispatch retries could not
help, because a weekly limit outlasts all three. The only way through was Security signing each head
by hand.

Now, when the first run ends on a usage limit (the trusted classifier's `limit` mode, read from
main's copy), `claude-code-review.yml` runs the same review once more in the same job on
`CLAUDE_CODE_OAUTH_TOKEN_FALLBACK` (a sign-in from a different account), or else on the opt-in
`CLAUDE_REVIEW_API_KEY`. The second attempt reuses the first's env, prompt, allowed bots and
`claude_args` by YAML alias, and `test-review-classifier.sh` pins that. The verdict and the check
read whichever attempt ran last. With both out, the check stays red and the PR's comment says when
the limit resets and that Security can sign the head. The job timeout goes from 25 to 45 minutes so
two attempts at the turn ceiling fit. `ci/gates.yaml` now records `outside_account` and
`second_path`, and the census fails a gate that names the first without the second.

Dormant until the operator adds one of the two secrets: with neither set, the decision step answers
`none` and every step reads the first run exactly as before. No required check changes: hygiene.

Baseline: Nov 23-24, PRs waited hours with no `security-verdict` while the one account was out
(every run in that window was `quota_*`).
Target: once a second credential is set, no PR goes without a review verdict because one account
is out. A `quota_*` outcome class appears only when both are out, and each fallback run shows a
`review-credential` notice.
Evaluate: Dec 14, over the `claude-code-review` runs since the secret was added (count the
`review-credential` notices and the `quota_*` classes).

Revert if the second attempt ever runs on anything but a usage limit, or posts a verdict the first
attempt's settings would not have allowed. If the second attempt fails at startup in a way the first
does not, remove the secret to make the path dormant again, then fix the step.

Follow-up (Security's review of #4774): before the second attempt runs, the decision step clears the
Security lens details the stopped attempt saved, so only findings from the attempt whose verdict is
on the PR reach Security. `test-review-classifier.sh` now pins the clear and the first log's move,
and that both come after the `none` exit. The comment on the turn cap names the 45-minute timeout.
