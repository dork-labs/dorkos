---
id: 261203-213357
title: Verify that Codex declines an ordinary file edit
kind: experiment
status: proposed
actor: agent
gates:
  - wf.codex-binary-macos.codex-binary-macos
  - wf.test.codex-sandbox
prs: []
hypothesis:
  metric: gate.wf.codex-binary-macos.codex-binary-macos.duration_p90@pull_request
  baseline: 7.3
  baseline_source: 'ci-steward-data 997bb9cfd, snapshots/2026-12-02.json, 19 completed macOS Codex binary pull-request job durations'
  target: 7.6
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-3597 adds one ordinary file-edit decline case to the existing native Codex
suite. It checks that the proposed edit appears before the response and that
declining preserves the sample file. Both hosted operating systems already run
the file.

Allow 18 seconds of added pull-request job p90 over 14 days. The baseline is
provisional because one collector day is missing. Compare the job and case
timings if p90 exceeds 7.6 minutes. Revert the added case if its runtime caused
the overrun.
