---
id: 261223-193629
title: release-qa passes declared removals and judges the backup by its fastest of five at 1.10x + 10 s
kind: experiment
status: proposed
actor: agent
gates:
  - wf.release-qa.rows
prs: []
hypothesis:
  metric: gate.wf.release-qa.rows.failure_rate@workflow_dispatch
  baseline: 0.67
  baseline_source: 'release-qa runs 51063357096 (failure), 51110512773 (success) and 51387785916 attempt 1 (failure: NO GO on config, rows-kept and timing-backup, all three a planned removal or noise).'
  target: 0.34
  after_days: 14
ratchet-release: []
field-changes: []
---

v0.161.0's release-qa said NO GO on three rows that were not regressions: `config`
(`mcp.apiKey`, removed on purpose by the `0.161.0` config migration), `rows-kept`
(`credential_marks`, dropped on purpose by `dor5614_drop_legacy_mcp_key`) and
`timing-backup` (median of 3, with one side's own runs spread 36-64 s).

- A dropped table or a removed config key passes only when a migration in the
  range declares it: a `DROP TABLE` in the range's own Drizzle SQL (a rebuild is
  not a removal), or the key in `config-migrations/removals.json` under a version
  in the range. The PASS line names each one, with the rows a dropped table held.
  Anything else removed still fails.
- `timing-backup` takes 5 interleaved runs a side (was 3) and compares the fastest
  of each against 1.10x + 10 s (the PM's Dec 23 ruling, replacing the backup part
  of the Dec 15 rule); the row prints both minimums, the bar and the margin, and
  medians are printed, not judged. Attempt 1
  spent ~16 min on this row (about 8 min seeding, ~78 s a sample), so the two
  extra rounds add ~5 min: the job goes from ~46 to ~52 minutes, under its 60-minute
  aim and 75-minute timeout.
- `scripts/test-release-qa-rows.sh` covers both with fixed numbers.

Measure: the `rows` job's failure rate over the next releases, read by hand
against each failure's cause (a real regression is a correct failure).

Revert if a release ships a table drop or key removal nobody declared, a backup
slowdown over 1.10x + 10 s passes, or `rows` hits its 75-minute timeout.
