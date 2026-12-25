---
id: 261224-221649
title: "The computer entry's import allow list may only lose entries, judged by the ratchet step against the real base"
kind: experiment
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
hypothesis:
  metric: 'tracked.computer-entry-imports-space'
  baseline: 285
  baseline_source: 'apps/server/src/__tests__/computer-entry-imports-baseline.json on feat/c23a-computer-entry at 2ec52ba55f: space 285, frontDoor 10'
  target: 285
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5158, step C23a of spec `computer-side-starts-alone` (§7.4, Security condition C11). The computer entry's graph test (`apps/server/src/__tests__/computer-entry-imports.test.ts`) holds the entry's space-side and front-door files to a committed allow list, both ways. Whether the list itself grew needs the base commit, and the test read it as `HEAD^1`. That cannot work where the test runs: the test shards check out one commit (`fetch-depth: 1`, DOR-3769), so `HEAD^1` is absent and the check failed on every pull request; and in the merge queue `HEAD^1` is the previous queue entry, not main.

`scripts/computer-entry-imports/check-computer-entry-imports.ts` takes that one judgement over, as one more entry in `scripts/ratchets/registry.ts`. `pnpm ratchet` hands it the base the `typecheck` job already chooses for every ratchet (the merge's first parent on a pull request, `merge_group.base_sha` in the queue). With `--base`, an entry the list names that the base's list does not fails; a base that is not a commit fails (exit 2), never passes; a list new on the branch passes. The graph test keeps every other rule.

Hypothesis: the list's `space` count does not rise while C23 lands and falls to zero at C23b. It reads one JSON file twice and adds no job, trigger or required check, so it should not move the `typecheck` job's p90.

Revert or rework if it fails a change that added nothing to the list, or once the space section is empty and C23b's own check holds the same line.
