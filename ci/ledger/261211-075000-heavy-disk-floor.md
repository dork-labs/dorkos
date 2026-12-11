---
id: 261211-075000
title: Every heavy job refuses under the disk floor and names the growers
kind: experiment
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
hypothesis:
  metric: tracked.disk-low-incidents
  baseline: 1
  baseline_source: 'Dec 4-10 2026: one fall under 10 GB on the shared Mac (Dec 10, 26 GB to 2.2 GB in about an hour during the 0.148.0 publish; QA post in #dorkos-app 17:33Z). Earlier falls: Oct 18 (133 MB), Oct 21 (2.6 GB).'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

## What changed

`contributing/ci.md` has named a 25 GB disk floor since October, and nothing enforced it for the
first heavy job: only a second job beside it checked the disk (DOR-5073, 50 GB). Now every heavy job
(`pnpm heavy`, `--job`, `--tests`, `--label`; never the commit gate) reads the free disk before it
joins any line (`scripts/lib/heavy-disk.sh`):

- under `local.heavy_disk_floor_gb` (25) it runs nothing, exits 75 and notes `disk_refused <GB>`;
  a refused labelled run keeps its place;
- under `local.heavy_disk_alert_gb` (30) it runs after a warning and notes `disk_low <GB>`;
- both print the top five growers since the last reading, by path and owner: this repo's
  worktrees, the temp folder, each agent's folder, the database and its backups, Codex
  worktrees, app caches, the pnpm store and Docker's disk image. One bounded `du` (45 s), kept
  30 minutes in the lock folder.

A follow-up (PM, Dec 11) adds two causes `du` can't name, printed as `Cause:` lines: a running buildx
container builder (image `moby/buildkit`, whose cache lives in a Docker volume `docker builder prune`
never sees), and a worktree installed with `pnpm install --force` (its `.modules.yaml` skipped nothing,
so it holds every platform's binaries, about 3.5 GB). `docker ps` is bounded at 10 s.

An unreadable reading lets the job through, as an unreadable load does. `DORKOS_HEAVY_LOCK=0`, CI,
nested calls and `--hold` are never checked.

## Why

On Dec 10 the Mac went from 26 GB to 2.2 GB free in about an hour, with dork.db open. The grower
was a 9.3 GB image export in `/private/tmp` plus about 28 GB of build cache inside a Docker volume,
and finding it took the first hour. Heavy jobs kept starting the whole time. The list of growers is
what was missing; Docker's disk image is on it because volumes hide build cache from
`docker builder prune`.

## What would make us revert

`disk_refused` notes on a day the disk had room (a wrong reading), or the 45 s measure slowing
heavy jobs under 30 GB enough that agents use `DORKOS_HEAVY_LOCK=0` as a habit. Lower the bound or
the list before removing the floor.
