---
id: 261216-120000
title: Security is not a hold reason, and security-review stops reading as a wait
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Decided Dec 16 by the lead, Dorian and Security: `pr-gates` is the only required Security check.
It passes on the cloud Security review's verdict or on Security's SSH-signed marker for the head,
and auto-merge waits for it. The `security-review` status from `security-gate.yml` is not required,
yet on every security-path head it posted `pending` and a PR comment ("Security gate:
`security-review = pending`"), and in label mode a status such as "security-reviewed is older than
the last push; remove it and add it again". Agents read that as a wait and put `hold` on the PR
"waiting on Security", which then needed a person to lift it after Security signed. The Nov 30
rewording (261130-125821) did not stop it.

Three changes, no ruleset, required check or state change:

1. `security-gate.mjs` posts no PR comment; who set the status goes to the job log. Every
   non-success `security-review` description on a PR head opens "Not required: pr-gates decides",
   and drops "remove it and add it again". The states (`pending`, `failure`, `success`) are
   unchanged, so the merge-group leg and arm.sh judge as before. The gate job's log and notice
   say "security-review (not required; pr-gates decides):" instead of "is waiting", and
   `security-review-initialize.yml`'s `initialize` job drops `pull-requests: write` (to `read`),
   which only the comment used; the client's `comment` method is gone with it.
2. `hold-reason-check.sh` fails a hold whose newest reason only waits on Security (a reason that
   also names ordering, a release, an outside dependency or a decision passes), and its `--reason`
   mode is what `open-pr.sh --hold` runs, so the rule has one home (AGENTS principle 5). The
   `hold-reason` check stays advisory.
3. `open-pr.sh` refuses `--extra-label skip-review` when the diff touches a security path:
   `skip-review` turns off the automated review that carries the cloud Security lens.

Baseline: Dec 2 to 16, 70 of 109 post-open Security signs came on PRs held "waiting on Security";
median open-to-sign 95 minutes.
Target: 0 Security-only holds over the 14 days after merge.
Evaluate: 2026-12-30, from the `hold:` comments on PRs opened since the merge and Security's signs.

Revert if Security finds the new wording hides a state it needs to see (reword it then), or if the
hold rule refuses a real reason no gate sees (widen the other-reason list in hold-reason-check.sh).
