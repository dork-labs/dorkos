---
id: 261224-133000
title: Server tests that boot cold share one 30s time limit, kept to startup tests by a guard
kind: experiment
status: proposed
actor: agent
gates: [wf.test.test-shard]
prs: [6207]
hypothesis:
  metric: tracked.server-cold-start-timeouts
  baseline: 3
  baseline_source: 'A lower bound: one day (Dec 24 2026), pull_request runs only, of test.yml, each red only on a 5000ms timeout with no failed assertion: run 51537363371 shard 1/6 on two attempts (codex-browser-fixture.test.ts, #6190), run 51581705941 shard 5/6 (replay-isolation.test.ts, "recorded demo boot").'
  target: 0
  after_days: 7
ratchet-release: []
field-changes: []
---

Follows 261224-110000 (shard headroom baseline). A server test that boots heavy code in its own
body pays for loading it when it is the first test in a cold worker. Vitest's 5s default then fires
with no assertion failing. Two such tests hit it on Dec 24. Four files had already set a limit by
hand (#6058, #6183, #6190 and the room hand-off tests), from 20s to 60s.

Now `apps/server/src/__tests__/cold-start.ts` exports one `COLD_START_TIMEOUT_MS` (30s) and an
`itColdStart` wrapper (Prettier re-wraps an `it` whose timeout isn't a number literal), with the
measured cold costs in its comment: 9-15s on CI and 11.9-14.8s alone on a Mac for the worst ones.
It replaces those hand-set limits and covers the tests that boot the runtimes (`registerRuntimes`),
the in-process test server (`bootInProcessTestServer`) or the test runtime over a fresh module graph
in their body: `startup/__tests__/replay-isolation.test.ts`,
`startup/test-composition/__tests__/codex-browser-fixture.test.ts`,
`services/rooms/__tests__/room-handoff.test.ts`, and the three `__tests__/harness-boot-*.test.ts`
files. `__tests__/cold-start-guard.test.ts` fails when a test file outside `startup/` or its short
named list uses the limit, and when a named file stops using it.

Left out on purpose:

- `routes/__tests__/browser-viewers-session.test.ts`, the six-route test (run 51475709007 shard 4/6
  timed out on it Dec 24). It is not a cold start: it runs second in its file, and 261224-110000
  measured it at 4.7-5.2s every day. It is slow every run, so its own 20s limit from #6135 stays.
- `services/runtimes/claude-code/__tests__/room-recovery-after-restart.test.ts` and
  `durable-room-recovery-production-runner.test.ts` also load a fresh module graph in their body,
  but neither has timed out. If one does, add it to the guard's list in the fixing PR.

Rejected, as decided before this work: a suite-wide `testTimeout` raise (it would hide new slow
tests everywhere), and a globalSetup warm-up (globalSetup runs outside the workers, and isolated
files re-import anyway).

Baseline: 3 red shard attempts on Dec 24. It is a lower bound: one day, and pull_request runs only,
while the metric also counts merge_group and main push runs over 7 days. One of the two tests
(#6190) was already fixed by hand before this change, so a 0 afterwards shows the shared limit
holds, more than that this change alone removed the reds. Target: 0 over the 7 days after
merge, read by hand from test.yml shard logs (`tracked.server-cold-start-timeouts`). This entry
gates the same job as 261224-110000 inside its after-window, so that verdict may come back
inconclusive. Revert, or lower the limit, if a covered test hangs for the full 30s on a real break
that a 5s limit would have shown sooner.
