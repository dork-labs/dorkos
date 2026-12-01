---
id: 261201-214938
title: The label re-run holds its concurrency group at the job, so a skipped run never cancels a real one
kind: incident-fix
status: proposed
actor: agent
gates: [wf.required-workflows-on-label.rerun]
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: 'Dec 1 2026 21:45:27Z, #4927: security-reviewed then security-deep-reviewed a moment apart. The second run was skipped by the job if, but the workflow-level group with cancel-in-progress still cancelled the first run, so pr-gates was not re-run and Security re-ran its copy (46715583699) by REST by hand.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The concurrency group moves from the workflow to the `rerun` job, after its label `if`. A run for a
label outside the list is skipped and never joins the group, so it cannot cancel a run in progress for
a listed label. Revert if a label change ever leaves a required workflow un-re-run.
