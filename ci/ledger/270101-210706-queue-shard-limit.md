---
id: 270101-210706
title: Server changes run ten shards in the queue, and a dead shard ends at 38 minutes
kind: experiment
status: proposed
actor: agent
gates: [wf.test.test-shard, wf.test.test-shard-count]
prs: []
hypothesis:
  metric: gate.wf.test.test-shard.duration_p90@merge_group
  baseline: 30.9
  baseline_source: 'origin/ci-steward-data@bd0be877ec, snapshots/2026-12-29.json..2026-12-31.json: 1,415 merge_group test-shard durations, p50 24.8, p90 30.9, max 43.0 minutes, 27 of them over 38.'
  target: 27
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5098. On Jan 1, 2027 `test-shard (9/10)` at the head of the merge queue (#6700, job 164716554546) stopped answering. It ended 55 minutes after it started, left no log, and every build
behind it started over. Nothing merged for about an hour.

**Why 261229-071001 didn't help.** It put a 38-minute limit on the pull request suite step only, and
a step limit is enforced by the runner, so it can't end a job whose runner is dead. The job limit
can: all three dead shards seen so far (#6450, #6480, #6700) ended about 10 minutes after it. Its
memory watch also started after the queue's suite step, so the queue and `main` were never measured.

**What else the numbers showed:**

- Healthy six-way queue shards (a plan that reaches `apps/server`) ran up to 43.0 minutes against the
  limit of 45: 29 of 538 since Dec 29 took over 38.
- Healthy ten-way queue shards since Dec 29 did not pass 31.4 minutes (1,058 jobs). On pull requests
  and `main` the slowest of 520 recent ones took 30.6.
- Memory is not the likely cause. Across 80 pull request shards the least free memory was 8.2 GB, and
  none used swap. The queue and `main` are still unmeasured.
- The shard stopped at 45 minutes on `main` on Dec 31 (job 163928668327) was a different thing: its
  runner answered, but ran the client suite in 17 minutes instead of 3.

**The change:**

1. A queue plan that reaches `apps/server` gets ten shards, as pull requests have since 261228-113949.
2. The job limit drops from 45 to 38 minutes. A dead shard should then end about 7 minutes sooner. This
   limits the damage; it doesn't prevent the freeze, whose cause is still unknown.
3. The memory watch starts before both suite steps. The pull request step's own limit goes, because
   the job limit now does its work.

**Cost:** four more runners for each queue build that reaches `apps/server`.

**Revert** the limit to 45 if it stops a shard that was still making progress on a healthy runner, and
the split if the queue's wait for runners rises.
