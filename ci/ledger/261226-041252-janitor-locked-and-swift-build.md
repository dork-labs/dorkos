---
id: 261226-041252
title: The worktree janitor keeps locked worktrees and clears Swift build folders
kind: hygiene
status: active
actor: agent
gates:
  - wf.scripts-test.harness
prs: []
ratchet-release: []
field-changes: []
---

Two things made `scripts/worktree-janitor.sh --fix` worse at its job.

It planned to remove finished worktrees that somebody had locked with
`git worktree lock`. git refuses those, so each daily run ended in failures that
nobody could act on. The gate now takes a required `isLocked` field and answers
`KEEP locked-worktree`.

It also kept finished worktrees whose only leftover was a `.build` folder, which
Swift's package manager writes. That folder now counts as rebuildable, but only
when git ignores the folder itself and tracks nothing in it.

A worktree that holds another worktree inside an ignored folder is now always
kept, because removing the outer one takes the inner one with it.

The new vitest suite, `scripts/__tests__/worktree-janitor-worktree-state.test.ts`,
runs the janitor against a throwaway repo for both. It runs in the `harness`
job's existing glob. Nothing in CI measures the outcome on the operator's Mac, so
this is hygiene, not a hypothesis. No required check, deadline, shard, retry or
coverage rule changes. Revert by reverting the PR.
