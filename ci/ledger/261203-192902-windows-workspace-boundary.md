---
id: 261203-192902
title: Run the workspace boundary test on Windows
kind: experiment
status: proposed
actor: agent
gates:
  - wf.check-harness-windows.harness-windows
prs: []
hypothesis:
  metric: gate.wf.check-harness-windows.harness-windows.duration_p90@pull_request
  baseline: 10
  baseline_source: 'ci-steward-data 997bb9cfd, snapshots/2026-12-02.json, 100 harness-windows pull_request durations, p90 9.95 min rounded to 10.0'
  target: 10.5
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-4792. The [Windows job on #5121](https://github.com/dork-labs/dorkos/actions/runs/47106809692/job/144254684414)
passed without running the workspace boundary test. Add that file as a separate
step using the same scope and build as the isolated-extension suite. It checks
ordinary project access, private data and ready workspaces on a real drive root.

Allow 30 seconds of added p90 job time over 14 days. The baseline is provisional
because the collector flagged unrelated ruleset drift. If p90 exceeds 10.5 minutes,
check the step timings and revert the new step if it caused the overrun. Treat an
assertion failure as a possible Windows regression and investigate it separately.
