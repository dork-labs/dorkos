---
id: 261201-003214
title: The test budget fails a package past both parts only when it added test lines since the base
kind: incident-fix
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
hypothesis:
  metric: gate.wf.typecheck.typecheck.ejections_caused
  baseline: 2
  baseline_source: 'DOR-5581. Week of Nov 24 2026: the test-ratio ratchet ejected #4735 and #4734 (and others; t13 via t8), and #4789 failed pre-push at 1.2008. apps/server held 928,789 test lines against a count of 872,150, so it rode its ratio alone (1.199 against 1.2), and a PR that deleted server source pushed it over. Only the test-ratio share of the typecheck ejections is counted here.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

A test budget has two parts, and a package passes while under either: a ratio and a count. The count was
meant to let a package delete source without failing. Once tests grow past the count, which the ratio allows,
the package rides on the ratio alone, and deleting source pushes the ratio up. A cleanup PR could then turn
the next PR red. Two PRs that each passed alone could leave main over, and the required `typecheck` would
then fail for every PR.

With `--base` (pre-push, and the required `typecheck` job's ratchet step), a package past both parts now
fails only when it added test lines since the base. `scripts/test-ratio/test-delta.ts` reads only the test
files that differ from the base. The counting helpers move to `counting.ts`, so both modules count the same
way. The repo-wide test (no base) still checks new packages and leaves `over` to `--base`. The ceilings,
"never raise a budget" and the weekly prune are unchanged.

Evaluate: no ejection or pre-push failure on test-ratio for a PR that added no test lines. A PR that adds
tests while over still fails. Revert if the weekly prune stops lowering ceilings because nothing fails.
