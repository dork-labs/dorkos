---
id: 261224-073000
title: A pull request red only on a listed codex-sandbox race gets its failed jobs re-run once
kind: experiment
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: [6184]
hypothesis:
  metric: tracked.job-flake-pr-wait
  baseline: 107
  baseline_source: '#6177: test run 51513155209 attempt 1 failed at 05:28:53Z on 2026-12-24 with codex-sandbox alone (job 159199376957, "ENOENT: no such file or directory, stat ''/tmp/.git''"), and the fan-in only at "Require the real Codex sandbox proof green". flake-rerun.sh answered SKIP other-job-failed, so it stayed red until Dorian re-ran it by hand at 07:16:14Z (107 minutes). The same race failed runs 51518853511 (#6138), 51511104424 (merge queue, #6158), 51516068404 and 51520648818 (#6178) that day.'
  target: 30
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098, extending 261224-001832 (flake-rerun). `codex-sandbox` in test.yml fails on a known race:
a Codex sandbox policy check stats a `/tmp/.git` that another parallel binary test creates and
removes. The product fix is in flight separately. No test file names the cause, so
`ci/known-flakes.txt` cannot cover it, and `scripts/flake-rerun.sh` judged only `test-shard (k/n)`
jobs: anything else was `SKIP other-job-failed`, and the PR waited for a person.

Now `flake-rerun.sh` names a small table of non-shard jobs (`job_flake_step`, today only
`codex-sandbox`), each with the one step it may fail at ("Run the real Codex binary and
protected-file controls") and the one `test` fan-in step that reports it ("Require the real Codex
sandbox proof green", read from run 51513155209's attempt-1 jobs). A new list,
`ci/known-job-flakes.txt`, read from main like the test-file list, gives per job the log lines that
explain the failure: `job<TAB>signature<TAB>owner=… ticket=…`, matched with `grep -F` over the log
with timestamps and colour codes removed. A run is re-run (`rerun-failed-jobs`) only when every
failed job is a covered shard or a table job whose log holds a listed signature, and the fan-in
failed only at "Require all shards green" (a shard failed) or the table job's roll-up (none did).
Everything else stays as it was: first attempt only, once per head across the event and sweep legs,
the same caps, the same `judge_run`. An unreadable or empty log, a missing list, a signature listed
for another job, or any other failed job or step is a SKIP. The list cannot add a job: a line for a
job outside the table is ignored and fails `check-job-list`. A dry verdict over the real inputs of
run 51513155209 answers `RERUN known-job-flake`.

Baseline: 107 minutes from a race-only codex-sandbox failure to a re-run, and only because a person
noticed (#6177). Target: such a PR's failed jobs are re-run within one sweep (30 minutes) of the
failure, once per head. Evaluate 2027-01-07, from this workflow's run logs (each
`reason=known-job-flake` line against the failed run's finish time) and `tracked.job-flake-pr-wait`.

Revert if it re-runs a head twice, re-runs a run whose codex-sandbox log lacked a listed signature,
or the listed race turns out to be hiding a real break that merged. Remove the list line in the PR
that lands the product fix.
