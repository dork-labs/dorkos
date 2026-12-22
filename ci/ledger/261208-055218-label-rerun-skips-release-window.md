---
id: 261208-055218
title: A label change no longer re-runs release-window, and security-gate dates a check by when it turned green
kind: incident-fix
status: proposed
actor: agent
gates: [wf.queue-required-workflows-on-label.rerun]
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: "Dec 8 2026, #5105: every label change re-ran the head's old release-window run from the Dec 6 freeze (attempt 5 by then). Each re-run passed after the label, so security-gate read security-reviewed as older than a required check and refused every relabel. Any PR with an old release-window run is stuck the same way."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Two changes. `required-workflows-on-label` (and its `pull_request` twin) re-runs only pr-gates and
not-held on a label change: release-window reads no label, and `release-window-refresh` already
re-runs its failed runs when a freeze lifts. And `lastRequiredCheck` now reads every attempt
(`check-runs?filter=all`) and dates each required check by the first pass of the unbroken run of
passes that ends in its newest result. A re-run that passes again changes nothing Security saw, so it
no longer makes a label look older; a check that turns green after the label still refuses it.
Revert if a label goes on before a required check's result changed and the gate accepts it.

Dec 8, 2026: `wf.required-workflows-on-label.rerun` dropped from `gates`; that workflow is deleted and its twin, still listed, carries the same change (ledger 261208-120500).

Retired gate ids dropped 2026-12-19 (ledger 261219-225240): wf.security-gate.security-gate; the label-era workflow is gone, its change lives on in queue-required-workflows-on-label.yml.
