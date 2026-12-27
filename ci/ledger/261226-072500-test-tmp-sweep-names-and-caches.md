---
id: 261226-072500
title: The test temp sweep knows the newer test names, Vitest's caches and Node's compile cache
kind: hygiene
status: active
actor: agent
gates:
  - wf.scripts-test.fixtures
prs: []
ratchet-release: []
field-changes: []
---

On 2026-12-25 this Mac's `$TMPDIR` held about 85,000 top-level folders. The
sweep's list dated from October, so it matched only 1,677 of them. Newer tests,
Vitest's own caches from killed runs (5.5 GB) and Node's compile cache (6.4 GB)
were never looked at.

`scripts/sweep-test-tmp.sh` now also takes:

- 94 more prefixes from this repo's tests, each checked against the call that
  makes it;
- Vitest transform caches, matched by a 21-character name and by contents;
- files past the age floor in `node-compile-cache`. The folders stay.

The 24 hour floor, the `lsof` in-use check and the root checks are unchanged.
Two of the worst tests, `gate-action-id-behaviour` and `computer-entry`, now
delete their own folder.

The existing step `bash scripts/test-sweep-test-tmp.sh` gains three cases, each
keep paired with a control that goes. No required check, deadline, shard, retry
or coverage rule changes. Nothing in CI measures the operator's Mac; the number
to watch is the "allowlisted entries" line in the sweep's log. Revert if the
sweep ever removes a folder a run still needed.
