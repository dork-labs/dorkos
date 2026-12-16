---
id: 261207-170538
title: Split the Dependabot npm job into three shards on the root so each finishes and opens its group PR
kind: experiment
status: reverted
actor: agent
gates: []
prs: [5353]
hypothesis:
  metric: tracked.dependabot-npm-shards-finished
  baseline: 0
  baseline_source: 'Dependabot npm version-update runs on dork-labs/dorkos, every Monday from Nov 2 to Dec 7 2026: each was the single job "npm_and_yarn in /." and each was cancelled at about 55 minutes; 0 group PRs opened in 6 weeks. Run 47764135710 (Dec 7) started 06:30 UTC, was cancelled at 07:24 UTC during the 182nd dependency check, with about 260 direct dependencies to check.'
  target: 3
  after_days: 7
ratchet-release: []
field-changes: []
---

## Why

`.github/dependabot.yml` had one npm entry for the whole pnpm workspace. One entry is one
job. That job checks each direct dependency in turn, and each check is a pnpm resolution
of 20 to 80 seconds. It got through about 182 of about 260 checks before it was
cancelled, so it never opened its group PR.

Pointing entries at workspace members (`directory: /apps/server`) does not work for pnpm.
dependabot-core finds the root lockfile from a member directory, but it fetches it as a
support file. When a package.json changes too, the PR leaves the lockfile out
(`dependency_change_builder.rb`: `updated_files = all_files.reject(&:support_file?)`).
When only the lockfile changes, it stops with "Updating workspaces from inside a
workspace subdirectory is not supported ... Dependabot should only update from the root
workspace." (`npm_and_yarn/file_updater.rb`).

## What changed

There are now three npm entries, all on the root, spelled `/`, `/apps/..` and `/packages/..`.
dependabot-core cleans the directory (`Pathname.new(source.directory).cleanpath`), so
each runs on the root. GitHub does not document whether its uniqueness check compares the
strings as written; this is the undocumented part.

Each entry has `allow:` patterns on the first character of the name after an optional `@`,
each with `dependency-type: direct`, so each job checks about a third of the names:

| Shard | Directory      | First characters | Direct deps (Dec 7) |
| ----- | -------------- | ---------------- | ------------------- |
| 1     | `/`            | a-e, s           | 88                  |
| 2     | `/apps/..`     | f-o, q, r        | 89                  |
| 3     | `/packages/..` | p, t-z, 0-9      | 82                  |

Lockstep families stay in one shard each: `esbuild` and `@esbuild/*` in shard 1,
`@ngrok/*` in shard 2. The ignored SDK families sit in shards 1 and 2. Every entry keeps the
same schedule, cooldown, `ignore` list, labels and open-PR limit, and has its own catch-all
minor+patch group. `scripts/__tests__/dependabot-lockstep-families.test.ts` pins this:
same settings in every shard, each direct dependency in exactly one shard, 100 or fewer
per shard, every family in one shard, and `dependency-type: direct` on every allow item.

## How to read it

Dependabot re-runs its jobs when the config changes on `main`. On the first round after
merge (that re-run, or the next Monday at the latest), count the npm jobs that finish
without being cancelled and open or refresh their group PR. Target 3.

## Revert if

- GitHub rejects the config (an error on the Dependabot config check or in Insights >
  Dependency graph > Dependabot) because it treats the three directories as one: go back
  to one entry and replace the npm job with a scheduled workflow (`pnpm update -r` inside
  ranges, one PR), proposed as alternative B on Dec 7.
- A shard still times out: move letters to a smaller shard, or add a fourth.
- Security update PRs stop opening for a direct dependency outside shard 1. Which of the
  three entries GitHub uses for a security job on the root is not documented, and its
  `allow` names only a third of the dependencies.

## Reverted (Dec 7)

GitHub rejected the file within the hour: "updates/1 and /2 directory must not include
'..'" (reported by DorkOS QA). Its validator refuses `..` outright, and the options
reference says entries for one ecosystem and target branch must not overlap in
directories, so no spelling of the root three ways is supported. The only documented way
to repeat an ecosystem and directory is a different `target-branch`, which does not
help here. `.github/dependabot.yml` and the lockstep test go back to the single `/` entry,
byte for byte the version that ran until #5353, so the Monday npm job times out again
(baseline above). The fix moves to alternative B: a scheduled `pnpm update -r` workflow
that opens one PR, which needs Security's token design first. Until then QA's weekly
routine bump (#5348) carries the backlog by hand.
