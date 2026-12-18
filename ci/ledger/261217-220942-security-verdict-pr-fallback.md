---
id: 261217-220942
title: The Security lens verdict reaches pull requests into a branch other than main
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.pr-gates.pr-gates
prs: []
ratchet-release: []
field-changes: []
---

Incident, Dec 17: the daily release's PR #5800 (into `release/v0.155.0`) got no `security-verdict`
status, so `pr-gates` stayed red. `security-verdict.yml` took the PR number only from
`workflow_run.pull_requests`, and GitHub leaves that list empty for a pull request whose base is
not the default branch. The job logged "No same-repo pull request ... nothing to post" and exited 0. Pull requests stacked on another PR miss their verdict the same way.

Fix, as Security specified: when the run's list has no PR for the head,
`.github/scripts/security-verdict-pr.sh` (main's copy, sparse-checked out like the rest) asks
GitHub for the commit's pull requests, keeps only OPEN ones whose head is exactly that commit in
this repository, and answers only when exactly one is left. None or several: nothing is posted,
with the same notice as before. A failed read is a red job, never a guess. The verdict rules
(`scripts/security-verdict-check.sh`) are unchanged; this only says which PR they are read on.
Still `workflow_run`, still main's copy. Nothing keys on the branch name, the title or the author.
The status is still posted on the commit, as before; "exactly one" picks the PR whose verdict
marker is read, it does not scope the status to that PR.

Fixtures: `scripts/test-security-verdict-pr.sh` (run's own list, no list with one match, none,
two, a fork head, a closed PR, a moved head, a failed read).

Done when the next release PR into `release/*` gets a `security-verdict` status. Revert if a
verdict is ever posted on a pull request other than the one the review run judged.
