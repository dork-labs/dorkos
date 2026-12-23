---
id: 261223-012246
title: Capacity limits wait, name their setting, and guard only real resources
status: accepted
created: 2026-12-23
spec: null
superseded-by: null
amends: [260812-134510, 261124-174221]
---

# 261223-012246. Capacity limits wait, name their setting, and guard only real resources

## Status

Accepted 2026-12-23 (design approved by Dorian on 2026-12-22, DOR-5754).

Amends [260812-134510](260812-134510-persistent-streaming-input-sessions.md): the clause "`MAX_SESSIONS` stays a hard refusal ceiling" is retired. Warmth as a cache rationed by least recent use stands. Amends [261124-174221](261124-174221-one-memory-aware-budget-for-agent-work-on-a-computer.md): "so does the separate `MAX_SESSIONS` ceiling on session records" is retired; the budget itself stands.

## Context

DorkOS had three capacity limits. "Agent chats at once" (`runtimes.maxAgentChats`) guards work and waits at admission. The warm-process ceiling (`runtimes.claudeCode.maxWarmProcesses`, sized to memory when unset) guards memory and waits for a slot. The third, `SESSIONS.MAX_SESSIONS = 50`, counted in-memory session records in the Claude Code adapter only. It had no setting, and when every record was busy it threw `session_capacity_reached`, so a room turn was lost. On 2026-12-22 it fired twice on a busy Mac whatever the person's setting was. A busy record was already bounded by the other two limits and by what people type, so the 50 guarded nothing scarce.

## Decision

Every capacity limit, now and later, follows five rules:

1. **A limit exists only for a real, scarce resource:** work (CPU and load) or memory (running processes). Bookkeeping is not a resource. It is cleaned up, never capped.
2. **A full limit means waiting, never failing.** The waiting turn says so, and no turn is dropped.
3. **Every number comes from the machine or a setting**, never a bare constant. A message names the limit, its use and the setting that changes it.
4. **Every limit shows in Control Center:** its use, its size and why it is that size.
5. **One place decides.** Waits are decided at admission (`runs/admission.ts`) for every runtime, or as a runtime's wait for its own processes. An adapter never refuses because something is full.

Programs are one resource, so turns with Warm agents off (`runtimes.claudeCode.persistentSession: false`) wait on the same warm ceiling: each such turn starts its own program, and it starts only while warm processes plus those turns are below the ceiling (`slot-wait/cold-turn-slots.ts`). That matters because room turns never count toward "Agent chats at once" (`countsTowardCap` leaves out every room turn, whether a person posted or another agent @mentioned), so before this the 50 records were their only bound on that path.

So the session-record refusal is gone. Records follow processes: past a soft size of `SESSIONS.RECORDS_PER_WARM_PROCESS` (4) times the warm ceiling, idle records are cleared least recently used first. A busy record is never cleared and never refused. When busy records reach that same line, it is logged and reported as a likely leak (`likelyLeak` in the running-chats read), and the chat still starts. `capacity-refusal-census.test.ts` fails if a runtime adapter grows a capacity refusal.

## Consequences

### Positive

- A turn is never lost to bookkeeping. Two limits remain, both real, both settings, both shown in Control Center.
- Future limits have a rule and a test to meet.

### Negative

- A real leak of busy records no longer stops at 50. It grows until the alarm, which only logs and reports. The four-hour ceilings on parked prompts and background work still free every record eventually.
- The warm-slot wait still gives up after `SESSIONS.WARM_SLOT_WAIT_MS` (45 minutes). That is a wait on a real resource with a long bound, kept as it is. The census names it as the one allowed give-up.
- The waiting text (`SLOT_WAIT_TEXT`) does not yet name its limit and setting, as rule 3 asks. A follow-up from DOR-5754 covers it, with a check of Codex's MCP servers per thread.
