---
id: 261230-153500
title: A collector run with no day due still reports a drifted ruleset
kind: hygiene
status: active
actor: agent
gates: [wf.ci-steward.collect]
prs: []
ratchet-release: []
field-changes: []
---

The collector checks the live rulesets on every run, but it copied what it found only into the days it
collected. The first run after midnight collects yesterday, so it went red. The later runs that day had
no day due, dropped the same problem and went green. The red-main alarm opens an issue only after two
red scheduled runs in a row, so from Dec 26 to Dec 29 it opened none.

**The change:** the run's failures start from the repo-wide checks (rulesets and secret environments), so a
run with nothing to collect reports them too. Such a run writes no snapshot, so its log and job summary
name the problem and `pnpm ci:status` shows it only after the next run that collects a day.

**Expect `ci-steward` to stay red** after this merges, with one alarm issue open, until the live rulesets
and the repo's config match. That red is correct.

**Check it** on the first two scheduled runs after the merge: both red, and the alarm issue open.
