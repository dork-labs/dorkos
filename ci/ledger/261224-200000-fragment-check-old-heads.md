---
id: 261224-200000
title: The release-format fragment check skips on a PR head that predates its checker
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

#6218 (merged Dec 24 19:18Z) added a step to the required `fragment-present` job that runs
`node scripts/release/check-fragments.ts`. The job checks out the PR's head, not a merge with main, so
every open PR whose head predates #6218 failed with "Cannot find module
scripts/release/check-fragments.ts" (#6221 run 51679433679, #6214 run 51679774855). Without a fix, each
of those PRs would need a merge of main just to pass, which uses runner time and breaks stacks (DorkOS
Code, Dec 24).

The step now skips with a notice when the checker isn't in the checkout. It still fails on `merge_group`
when the checker is missing, and the queue's tree always has it. So every fragment is still parsed by
the release's own parser before it reaches main.

Revert, or drop the skip, once no open PR predates #6218.

Evaluate Jan 7: no `fragment-present` failure with "Cannot find module" on any PR, and no fragment the
release parser rejects reaches main.
