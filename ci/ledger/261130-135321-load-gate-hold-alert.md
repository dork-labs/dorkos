---
id: 261130-135321
title: The load gate tells a long holder, and shows waiters how long the slot has been held
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

On Nov 30 a hung server test (an endless loop, one worker spinning) held the load gate's only slot
for 69 minutes while 20 jobs waited. The only bound was the 240-minute hard cap. Nobody in line could
see how long the slot had been held, and the holder's own output said nothing. Ops found it by hand.

Alert only, as ops advised: a long real build and a hung test look the same from outside for a
while. `scripts/load-gate/turn.ts` now prints one line to the holder's own output at 45 minutes, and
every 15 after: "this <job> job has held a heavy-job slot for N min, and M wait behind it. If it is
stuck rather than working, stop it". Both times can be overridden by env, for tests. Every waiter's
notice adds ", the longest held N min", read through a new `TicketQueue.runningSince()`. Nothing is
ever stopped. Ops runs a 45-minute watcher as the human path. The no-output rule (treat 15 minutes
of silence as hung) waits until we see how often this fires. One slot stays.

Baseline: a 69-minute hold on Nov 30 was seen only when an agent noticed, with no signal from the
gate.
Target: every hold over 45 minutes shows in its holder's output, and in each waiter's notice.
Evaluate: Dec 14, counting holds over 45 minutes and whether each was a real build or a stuck run.

Revert if the alert fires on most real builds (raise the threshold instead), or if a holder's output
is broken by it.
