---
id: 261225-224617
title: release-qa knows the scheduled-run log drops rows after 7 days
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

release-qa run 51853370983 stopped v0.163.0 on `going-back-direct` and `going-back-restore`, both for
`pulse_dispatch_log 94->93`. DorkOS drops that log's rows once they are 7 days old. The seed spreads its
rows over 25 days, so about 0.7 of them an hour pass that age while the rows run, and the rows counted
one as lost. The run keeps only counts, so the row's own date was not seen.

- `pulse_dispatch_log` joins `turn_context_bodies` in `RETENTION`: only its rows inside the window, with a
  day's margin, must stay. Fewer rows younger than 6 days still fails. A row 6 to 7 days
  old lost by mistake no longer does. A table that lost old rows is named with its counts.
- The window is measured from the run's start in every snapshot. It was measured from each snapshot's own
  clock, so a row crossing the line between two snapshots would have read as lost as well.

Fixed cases in `scripts/release-qa/rows/test_rowlib.py`. Not done: `approvals` rows go a day after they expire. With 6
seeded, that could cause the same false stop, far less often. The fix there is in the seed.

Revert if a table that lost rows it should have
kept passes because of this.
