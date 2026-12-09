---
id: 261209-134003
title: git commit and git push no longer wait in the heavy-job line
kind: experiment
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
hypothesis:
  metric: tracked.gate-light-job-wait
  slo: local-commit
  baseline: 696
  baseline_source: 'Worst case, not a median (no median was measured): Dec 8-9 2026, builders waited about 11.6 h on git commit in the load gate (slots: 1) while a demo held that slot for 4 h, the hard cap. Read from the chats by the lead, not by the collector.'
  target: 1
  after_days: 7
ratchet-release: []
field-changes: []
---

`git commit` and `git push` leave the heavy list (`heavy-classifier.ts`): the commit hook lints only
staged files (DOR-5629) and CI is the gate. A commit still takes one of the older lock's slots for its
lint and waits up to 45 s for one, so the target is a minute, not zero. Someone with heavy hooks of their
own adds them back in `runtimes.loadGate.heavyCommands.add`.

One of three changes to the gate in one PR; the other two have their own entries (261209-141952 idle
release, 261209-141953 memory admission) and their own metrics, so none of the three confounds this one.

Revert if a commit or push hook is found to run a full build or test sweep again.
