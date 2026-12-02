---
id: 261202-130441
title: The pre-commit lint runs ESLint on the staged files only, per package, with a cache
kind: experiment
status: proposed
actor: agent
gates:
  - lefthook.pre-commit.lint
prs: []
hypothesis:
  metric: hook.pre-commit.duration_p90
  slo: local-commit
  baseline: 148
  baseline_source: 'ci-steward-data branch, local/clone-*/2026-11-1{0..6}.json (two clones), pre-commit whole-hook durations: 2526 runs, p50 59 s, p90 148 s (nearest rank). Daily: 96-746 runs, p50 41-84 s, p90 96-203 s.'
  target: 20
  after_days: 14
ratchet-release: []
field-changes: []
---

## What changed (DOR-5629)

The lefthook `pre-commit` `lint` command ran `turbo lint --affected` against origin/main: every
changed package and everything that imports it. It now runs `scripts/staged-lint-check.mjs` on
lefthook's `{staged_files}` (glob: ts, tsx, mts, cts, js, jsx, mjs, cjs), still inside
`scripts/heavy-run-lock.sh`. The script groups the files by package and runs that package's ESLint
once, from the package directory, so each file gets its own package's flat config, as `turbo lint`
does. It keeps each package's lint targets (`eslint src/` packages skip files outside `src/`),
skips packages with no `lint` script, lints files outside apps/ and packages/ against the root
config (what `pnpm lint:root` does in CI), and skips paths no longer on disk. It passes
`--cache --cache-strategy content` with the cache in `node_modules/.cache/eslint/`, and
`--no-warn-ignored`. Like the package scripts and the `lint` check, it passes no `--max-warnings`.

The dependents are no longer linted at commit. The required `lint` check lints every package in full
on the PR and in the merge queue, so nothing that fails lint can merge. Pre-push and CI are unchanged.

## Measured before and after

Dec 2 2026, `/private/tmp/wt-latest` at origin/main f994c09717, one comment line staged, each run
alone through `pnpm heavy`. Seconds are wall time. Peak RSS: the largest single process
(`/usr/bin/time -l`) and the whole process tree (`ps` sampled every 200 ms). The turbo cache was warm
for untouched packages.

| staged file                             | command | wall   | peak single | peak tree | tasks run                |
| --------------------------------------- | ------- | ------ | ----------- | --------- | ------------------------ |
| apps/client/src/random-uuid-polyfill.ts | before  | 87.4 s | 2.64 GB     | 3.29 GB   | 5 of 27 (22 cached)      |
| apps/client/src/random-uuid-polyfill.ts | after   | 1.6 s  | 0.30 GB     | 0.33 GB   | 1 ESLint process, 1 file |
| apps/server/src/harness-boot.ts         | before  | 47.4 s | 1.16 GB     | 1.78 GB   | 5 of 28 (23 cached)      |
| apps/server/src/harness-boot.ts         | after   | 0.8 s  | 0.24 GB     | 0.25 GB   | 1 ESLint process, 1 file |

No rule in the shared config is type-aware (lint.yml says so), so ESLint never loads a TypeScript
program. Most of the 0.24-0.30 GB is loading the package's config and plugins; a commit with
many staged files was not measured.

## Verdict and revert

Target: whole-hook pre-commit p90 under 20 s over the 14 days after merge, with the peak memory per
hook recorded above. Counter-metric: `lint` failure rate on PRs. If it rises because lint breaks in
dependents now reach the PR, that is the expected cost (a red PR, not a red main). Revert only if
the PR `lint` failure rate costs more agent time than the commit hook saved.
