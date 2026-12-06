---
id: 261204-093007
title: The worktree janitor asks GitHub about PRs by head name, not one capped list
kind: hygiene
status: active
actor: agent
gates:
  - wf.scripts-test.harness
prs: []
ratchet-release: []
field-changes: []
---

`scripts/worktree-janitor.sh` listed every pull request in the repo with
`gh pr list --limit 5000` and, correctly, treated hitting the cap as "could not
ask". Once the repo passed 5000 PRs, every branch reported `pr-state-unknown`
and each daily run removed nothing.

It now asks one GraphQL query per batch of 40 branches, by head name, and only
for the branches it will judge. A branch missing from the answer, a failed or
malformed reply, and a branch with more PRs than one page holds all reach the
gate as UNKNOWN, never NONE. A new vitest suite,
`scripts/__tests__/worktree-janitor-pr-lookup.test.ts`, pins each of those with
a branch that rule 2 would reap under a wrong NONE. It runs in the `harness`
job's existing glob.

The decision script and its fixtures are unchanged. Nothing in CI measures the
outcome on the operator's Mac, so this is hygiene, not a hypothesis. No required
check, deadline, shard, retry or coverage rule changes. Revert by reverting the
PR.
