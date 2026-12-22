---
id: 261220-024500
title: The daily release asks QA for its GO by itself and never dispatches Release Publish twice
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.qa-ask
prs: []
hypothesis:
  metric: tracked.release-hand-dispatches
  baseline: 5
  baseline_source: "v0.157.0 (Dec 19 2026): every QA GO issue since #5689 was opened by hand because qa-go-ask.sh parse never matched the decision's v<X.Y.Z>, and run 50547004821 dispatched Release Publish a second time while npm was still catching up."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The `qa-ask` job opens the QA GO issue on the release's own wait, and a release never
dispatches Release Publish twice for one version.

- `qa-go-ask.sh parse` reads `WAIT the tag for v<X.Y.Z> …`, the text `decide`
  really prints; a test feeds it a real `decide` output so the two cannot drift.
- `facts` records a Release Publish success created after the version's newest
  native artifact run. `decide` waits while npm does not show the version yet, and
  refuses after an hour so a person looks; it never publishes again.

Measure: on the next two releases, the QA GO issue's author is the workflow, and
release-publish.yml has exactly one run per version.

Revert if a release stalls on the new wait with the version on npm.
