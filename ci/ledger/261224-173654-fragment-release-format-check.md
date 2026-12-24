---
id: 261224-173654
title: Pull requests check touched fragments with the release commit's own parser
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.changelog-fragment-check.fragment-present
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: '2026-12-24: #6216 fixes a fragment #6148 merged a day earlier. The daily release stopped at its release-commit step on changelog/unreleased/261223-132230-a-chat-and-the-latest-chats-on-the-mount.md, "has frontmatter other than a covers: list". An exact auto-revert in #6148 left a `# Reverted ...` YAML comment inside covers:. changelog_backfill.py --validate --changed-only, run since 4ab7bbc590~1, checked 28 fragments and passed it.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The daily release parses every fragment with `scripts/release/fragments.ts` and stops
at the first one it can't place. The pull request gate only ran
`changelog_backfill.py --validate`, which reads `covers:` for coverage and is a
different, looser reader. So a fragment the release refuses could merge, and the
release found it at the worst time: no person reads the daily release before it ships.

Change: `fragment-present` gets one step, with no `if:`, that runs
`scripts/release/check-fragments.ts` on the fragments the pull request added, changed
or renamed (`git diff --diff-filter=AMR base..HEAD -- changelog/unreleased/`). The CLI
calls `parseFragments` one file at a time, so it is the release's rule, not a copy, and
it names every bad file. Same blast radius as `--changed-only`: a bad fragment already
on main never reds an innocent pull request. No `skip-changelog` bypass. On
`merge_group` the base is the queue's base, so it re-checks the real commit. Node 24
strips the types; no install. Cost: about a second per run.

`scripts/release/__tests__/check-fragments.test.ts` holds the exact Dec 24 shape.

The metric counts only fixes for a fragment the release refused. It is read by hand
from daily release runs and fix PRs, so a person writes this verdict on
2027-01-07. Revert if the step reds a pull request whose fragments the release would
have shipped.
