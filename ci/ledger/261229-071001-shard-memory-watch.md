---
id: 261229-071001
title: A frozen test shard stops early and leaves evidence
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098. Two pull request shards froze within a day of each other. Both were `test-shard (2/10)`:

| Pull request | Job          | Started           | Ended             |
| ------------ | ------------ | ----------------- | ----------------- |
| #6450        | 161962198530 | Dec 28, 19:00 UTC | Dec 28, 19:55 UTC |
| #6480        | 162294660654 | Dec 29, 06:13 UTC | Dec 29, 07:08 UTC |

Each ended 55 minutes after it started, 10 past the job's 45-minute limit, and left no log at all.
That is what a runner that has stopped answering looks like. They were the only two frozen shards
in the 60 newest pull request runs, and no shard that finished there took over 32 minutes. The
same shard had passed in 27 minutes on #6480's first head.

**The cause isn't known.** Running out of memory is one guess. Landing on shard 2 both times points
to a test there, but two sightings could also be chance.

**The change, in `test-shard`:**

- `scripts/ci-memory-watch.sh` (DOR-4813, already used by `credential-free-build`) samples memory
  every 5 seconds and prints the peak at the end of every run. If a runner dies outright it still
  prints nothing, but green runs then show how close each shard gets to the runner's 16 GB.
- The pull request suite step stops at 38 minutes, so a suite that freezes on a runner that still
  answers leaves its log and the memory report.

It also corrects the shard counts in `ci/gates.yaml`, which still said six.

**Read it** after the next frozen shard, or on Jan 5, 2027 if there is none: compare shard 2's peak
with the other nine. **Revert** the 38-minute limit if it stops a shard that was still making
progress. Drop the watch once the cause is found and fixed.
