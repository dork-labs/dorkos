---
id: 261201-155411
title: The packaged Community proof runs on PRs that change the restart recovery
kind: incident-fix
status: proposed
actor: agent
gates: [wf.test.community-packaged]
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: 'Dec 1 2026: #4833 changed apps/server/src/services/runs/recovery/ and passed its PR with community-packaged skipped (out of scope). It broke the proof on main ("the restarted local server replayed a historical Community entry into an agent turn"), was bisected and reverted (#4898), and main was red about two hours.'
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

The proof restarts the packaged local app, so the restart recovery code is on its path. The script's own
rule is to widen the list when a break on record came from outside it and cite the PR, and #4833 is that
case. Added: `^apps/server/src/services/runs/recovery/`. The rest of apps/server stays out on purpose. Revert
or narrow it if it makes the proof run on many PRs and catches nothing in 30 days.
