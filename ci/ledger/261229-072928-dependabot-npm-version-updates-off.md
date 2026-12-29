---
id: 261229-072928
title: Dependabot's weekly npm version updates are off; the deps-weekly run owns those bumps
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The weekly npm job has been cancelled at about 55 minutes on every run since Nov 2, so it has
opened no group PR (ledger 261207-170538; the Dec runs up to 52239736120 on Dec 28 did the same).
Each run spent 55 runner-minutes on nothing. Splitting the job into three was tried in that entry
and GitHub rejected the config.

QA's Monday `deps-weekly` run already makes the same patch and minor bumps, with a 21-day wait
instead of Dependabot's one day. So `open-pull-requests-limit` goes from 5 to 0 on the npm entry,
which is GitHub's documented way to turn version updates off for one ecosystem. This also drops
that entry's plan to build a scheduled `pnpm update -r` workflow: `deps-weekly` does that job.

**What stays.** npm security updates have their own limit, which this setting cannot change, and
run as separate jobs ("npm_and_yarn in /. for hono"). The npm entry stays because their PRs take
their labels from it. The GitHub Actions entry is untouched.

**How to tell it worked.** After merge, "Dependabot Updates" shows no more "npm_and_yarn in /."
runs without a "for <package>", and still shows security ones when an advisory lands.

**Revert if** security updates for npm stop running, or `deps-weekly` stops making these bumps.
