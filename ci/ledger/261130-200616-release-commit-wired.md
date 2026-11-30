---
id: 261130-200616
title: 'The daily release commit is wired (release-commit.ts --commit), with a pinned GitHub caller and a narrowed cut token'
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5574, the release lead's half of finishing DOR-5123. `daily-release.yml`'s `cut` job already
called `release-commit.ts --commit`, which refused. Now it commits the plan through the Git Data API
(`commitViaGitData`, over a caller that reaches only `https://api.github.com/repos/dork-labs/dorkos/git/`,
judged on the parsed URL), with `--parent "$P"` pinned to the checkout's detached HEAD. The release PR
is armed with `--match-head-commit`, so only the commit made here merges, and the cut job's App token
is narrowed to this repository with contents and pull-requests write (Security's S2 and S3).

No gate changes: `cut` still runs only when `DAILY_RELEASE_LIVE` is `on`, which stays off. Revert if a
rehearsal shows the narrowed token cannot open or arm the release PR.
