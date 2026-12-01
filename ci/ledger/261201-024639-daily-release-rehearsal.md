---
id: 261201-024639
title: The daily release can be rehearsed, a read-only replay of the steps after npm
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.rehearse
prs: []
ratchet-release: []
field-changes: []
---

DOR-5574, step 3 of the daily release's go-live order; same family as 261124-132333 and
261130-202508. Before `DAILY_RELEASE_LIVE` is turned on, every step should have run once on real
inputs with nothing written. A dispatch with `-f action=cut -f rehearse=true` now runs the `plan` job
as before (CUT, a dry run of the next version), then a new `rehearse` job that replays SURFACES,
HOMEBREW and BACKMERGE for the newest version on npm and prints each one, ending in OK or the refusal
the live step would give (`scripts/daily-release.sh rehearse`, in
`scripts/release/daily-release-rehearse.sh`).

The rehearse job names no secret; read-only permissions (`contents: read`, `actions: read`). It only
reads: no dispatch, no issue, and `backmerge.ts` runs with `--dry-run` and no token in its env.
`hold`, `cut` and `advance` skip on a rehearsal (`!inputs.rehearse` on each, and the plan step sets
`live=false`), and a rehearsal run has its own concurrency group. Security's ruling: yes with
conditions; its binding ones are pinned in `scripts/test-daily-release-rehearse.sh`, and
`contains` in `scripts/test-daily-release.sh` now matches a multi-line needle as one block.

Nothing measurable should move: the job runs only on a rehearsal dispatch. The first rehearsals are
expected to refuse at SURFACES and BACKMERGE until the first daily cut makes a `release/vX.Y.Z`
branch; no check is relaxed for the replay. Revert if a rehearsal run ever writes anything (a ref, a
release, a dispatch, an issue), or if `cut`, `hold` or `advance` runs on one.
