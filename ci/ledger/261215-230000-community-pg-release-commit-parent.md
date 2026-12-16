---
id: 261215-230000
title: community-pg-green accepts a daily release commit on its parent's run
kind: incident-fix
status: proposed
actor: agent
gates: [wf.publish-community.community-pg-green]
prs: []
hypothesis:
  metric: gate.wf.publish-community.community-pg-green.failure_rate
  baseline: 1
  baseline_source: "Dec 15 2026, run 49690395707: v0.154.0's community-pg-green failed with 'no push or canary run of test.yml on main has tested 058d3a07…'. A daily release tags its release commit on release/vX.Y.Z, never on main, so no push or canary run ever has it as its head: every daily-release tag fails this gate and publishes no Community image. Its parent d0b4aade… has a green push run (49671678807)."
  target: 0
  after_days: 7
ratchet-release: []
field-changes: []
---

A release gate rule for Security to read: `scripts/ci/community-pg-green.sh`.

The tagged commit T's own run still decides whenever one exists (a pass, a failure, a suite still
running). Only when no push or canary run of test.yml on main has tested T does the run of T's
parent P count, and only when all hold, each read GET only: T has exactly one parent P; T changes
only release files (the names and statuses `release-window-check.sh`'s `release_names_only`
accepts, less `agent-release-notes.ts`, each also a release file in the release-branch
`rules.ts`; the five package.json files equal P's apart from `version` and the API document apart
from `info.version`; 300 or more files refused); P is on main's first-parent history, read as
`release-gate.sh` reads it; and P passes `community-pg-green.jq` exactly as T would have. Anything
else refuses, naming the commit and the condition. Pinned by `scripts/test-community-pg-green.sh`,
which also checks the list against both proofs. Live, read only: v0.154.0 passes on P's run
49671678807, v0.146.0 still passes on its own run 47733765969.

Evaluate on 2026-12-22: the daily-release tags since then pass `community-pg-green` (target 0
failures from this cause).
