---
id: 261224-110000
title: Baseline for test-shard wall time and the 5s-limit server tests (Dec 14-24), for judging the next shard change
kind: experiment
status: proposed
actor: agent
gates: [wf.test.test-shard]
prs: []
hypothesis:
  metric: 'gate.wf.test.test-shard.duration_p50@merge_group'
  baseline: 19.4
  baseline_source: 'Main push runs of test.yml, 6 per day, Dec 14-24 2026 (per-day median of all 10 test-shard jobs, in minutes): 12-14 15.6, 12-15 15.9, 12-16 17.8, 12-17 15.4, 12-18 16.5, 12-19 15.3, 12-20 16.5, 12-21 17.6, 12-22 16.1, 12-23 17.9, 12-24 19.4. These are push runs; merge_group shards run the same suite.'
  target: 16.5
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098. Two server tests died at vitest's 5000ms default on Dec 24 with no failed assertion:
`apps/server/src/routes/__tests__/browser-viewers-session.test.ts` (#6135, fixed per test) and
`apps/server/src/startup/test-composition/__tests__/codex-browser-fixture.test.ts` (#6183; #6190
fixes it). This entry records the before numbers, so the next change to shard load can be judged
against them. The measurement scripts lived in a temp folder, so the numbers are kept here.

**Neither test drifted.** The six-route viewer test ran 4.69-5.24s on every sampled day, Dec 14-24.
The codex fixture's first test ran 4.0-8.5s, tracking how busy its shard was. Both always sat at
the limit.

**The shards got busier on Dec 23-24.** In the table below, "slowest shard" is the highest
per-shard median. "Files" is the server vitest file count in the shard that ran these tests.
"Setup" is server vitest setup time, summed over workers.

| Day   | Median shard (min) | Slowest shard (min) | Files   | Setup     |
| ----- | ------------------ | ------------------- | ------- | --------- |
| 12-14 | 15.6               | 17.6                | 382     | 0         |
| 12-18 | 16.5               | 18.4                | 387-388 | 0         |
| 12-22 | 16.1               | 19.5                | 393     | 0         |
| 12-23 | 17.9               | 20.3                | 399-401 | 288-317 s |
| 12-24 | 19.4               | 21.7                | 406-407 | 241-244 s |

**#6058 is ruled out.** It added `setupFiles: ['src/__tests__/setup/space-sources.ts']`, which is
why "Setup" above jumps from 0. DorkOS Code ran shard 1/10 (410 files, main 029782b0) with and
without that file, in turns (A B B A). Wall time was 231.9s and 229.1s with it, against 233.3s and
222.3s without. Setup plus import was 509-512s with it and 484-504s without. The setup time only
moves into import, because nearly every server test loads `@dorkos/db` and the shared registry anyway.
The real cost is about 1% of wall time, within noise, and setup time doesn't count toward a test's
timeout.

**What's left:** the suite grew from 382 to 407 files (+6%), and the Dec 23-24 samples are small
(6 runs a day) and may include busier runners. The shard count stayed at 10, the runner label stayed
`ubuntu-latest`, and the runner image (moved Dec 16-18) shows no step. The vitest bump in #6131
(4.1.11 to 4.1.12) is minor.

**Next step:** re-measure the median shard over Dec 25-31. If it stays above 18 min, rebalance the
shards or raise the count from 10, as a ledgered change judged against this table. The target is the
Dec 14-22 range (≤16.5 min). No suite-wide `testTimeout` raise, because that would only hide new slow
tests. Add the PR that makes the change to `prs:`.
