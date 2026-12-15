---
id: 261215-193629
title: orchestrating-parallel-work retires; its landing advice joins creating-pull-requests
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The Claude-only `orchestrating-parallel-work` skill repeated much of `creating-pull-requests`,
`working-in-worktrees` and the harness's own tool docs, and some of it had gone stale (run the
full suite locally after a rebase; check tests before opening). Two copies of the same advice
drift apart.

Its still-useful parts move: landing many branches at once (wave order, rebasing to both
intents, a trial merge of two in-flight branches, closing out by the review-findings rule) to
`creating-pull-requests/references/landing-many-branches.md`, linked from `SKILL.md`; batch
rules for running tasks in parallel to `contributing/flow-engine.md`. The skill and its
manifest entry go.

Docs only: no gate, script or required check changes, so no metric should move. Revert if an
agent landing a multi-branch programme cannot find the wave-order advice from
`creating-pull-requests`.
