---
id: 261223-180000
title: The daily snapshot records how long each gate job waited for a runner
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

A measurement, not a pipeline change: no gate, lane or trigger moves. The collector now keeps a
`queued` list on each gate's day, beside `durations` and in the same `[end second of day, seconds]`
shape: the job's `started_at` minus its run's `run_started_at` (the latest attempt's start, or
`created_at` when GitHub leaves it out). A job with either time missing, or one that started before
its run's latest attempt (a re-run's earlier job), gets no sample, never a 0. Skipped and cancelled
jobs get none, as with durations. Snapshots written before this have no `queued` field, and readers
treat that as unknown. A later digest line prints "gate queue time (yesterday): p50 / max".

Kind is hygiene because no catalogue metric moves yet: queue time has no `ci/metrics.yaml` id.

- Baseline: no queue time recorded.
- Target: queued pairs present for gate jobs in the next daily snapshot.
- Evaluate on 2026-12-30.

Revert if the samples disagree with what the Actions UI shows for the same jobs, or if the extra
field breaks a snapshot reader.
