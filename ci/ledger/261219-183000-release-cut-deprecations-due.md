---
id: 261219-183000
title: The cut refuses when deprecations fall due at its version, and warns three releases ahead
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
prs: []
hypothesis:
  metric: tracked.backmerge-deprecated-removal-reds
  baseline: 2
  baseline_source: 'The v0.155.0 (#5807) and v0.157.0 (#5904) back-merges went red on lint: setting VERSION to the new version turned `@deprecated since 0.x, remove in 0.y` markers into `dorkos/deprecated-removal` errors after the release was already on npm, and nothing before the cut looked.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

No back-merge goes red on `dorkos/deprecated-removal` once the cut refuses on due
markers (DOR-5744).

- `plan` runs main's `scripts/release-checks/deprecations-due.ts` on P's checkout,
  read as data, at the version release-commit.ts planned. A marker due there is
  exit 7: no cut, and the summary names the count and the first five `file:line`.
  A check that could not read the markers is exit 8, and never passes.
- A marker due within the next three minor versions is one `::warning::` with the
  list; the cut goes on.
- The script and the lint rule share `packages/eslint-config/rules/deprecation-schedule.js`
  (the tag pattern, the schedule pattern, the comparison).
  `scripts/release-checks/__tests__/deprecations-due.test.ts` runs both on the
  same fixtures (strings, templates, regular expressions, JSX, patch versions) and
  requires the same verdicts.
- The plan job's sparse checkout adds the script, the schedule module and
  `packages/eslint-config/package.json`. No new secret, permission or install.

Measure: the lint job of the back-merge PR for each of the next 5 releases (target:
none red on `dorkos/deprecated-removal`), and how many cuts this check refused
(each refusal should name markers a person then removed on main).

Known gap: the cut sees P, not main. A marker added on main after P with a removal
at the new version still reds the back-merge; the three-release warning covers
the usual case, where a marker is written well ahead of its removal.

Revert if the check refuses a cut for a marker the lint rule would not report, or
if its scan takes the plan job past its 15-minute timeout.
