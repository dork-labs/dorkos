---
id: 261207-140706
title: The permission gate across the wire
status: accepted
created: 2026-12-07
spec: space-computer-contract
superseded-by: null
amends: [261124-150516]
---

# 261207-140706. The permission gate across the wire

## Status

Accepted. The operator took the design note's picks on 2026-11-25 ("yes to all four", DOR-5166), and Security signed the trust decisions of the wire the same day (`specs/space-computer-contract/02-specification.md` §5.6 and §14). This record writes the decision down; the design is in [`design-permission-gate.md`](../specs/space-computer-contract/design-permission-gate.md), now its design note.

**Amends** [261124-150516](261124-150516-space-side-and-computer-side-one-contract-two-entries.md), which stays Accepted: it listed the permission gate as the one open question, and worded the answer as "the space side still deciding anything that changes state". That wording is retired; the rule below replaces it.

## Context

The space side holds an agent's rules and decides what it may do. The computer side runs the agent's turns, and a runtime checks each file edit and shell command beside its own process, many times a second. Today both sides share one process, so a runtime reads the agent's level by a function call. Across a wire, a round trip on every native call is too slow, and the computer runs agent code, so nothing it says can be trusted to grant power.

## Decision

We will split each trust decision by **authority, not by effect**.

- **Space side, on every call:** anything that uses what the space holds: a connection, a person's attention, another agent, a setting, a post in a room, a credential. Every DorkOS tool call crosses as `tools.call` and is decided where it runs. Whether a turn starts, its level and its starting marks are always the space side's.
- **Computer side, from a copy:** anything that uses only the computer's own files, processes and network. The computer decides it from a **read-only rules copy** for that one run, signed by the space side under its own label, and checked before each use.
- **The copy travels by `rules.put`**, before the turn starts and again on every change. A change is pushed, never polled; `rules.drop` ends it. No valid copy means no run.
- **`agents.sync` is never read for trust.** The agent facts it carries are a display copy. Trust rides only the signed rules copy.
- **The lease.** A copy lives at most five minutes, counted on the computer's own steady clock, and the space side renews it only while the channel is up. When the space side cannot be reached, the turn runs what the copy allows until the lease ends, then stops. A lowered level or a pause reaches a running turn by a new copy, or by the lease's end.
- **The computer acknowledges a stricter change.** A pause or a lowered level needs the computer's acknowledgement. With none within a few seconds while the channel is up, the space side interrupts the turn; with none by the lease's end, it starts no new turn on that computer.
- **Marks only tighten.** The computer may add a mark (its runtime read outside text); it can never clear one or raise a level.
- **A separate operating system user.** On every computer that is not the person's own Mac, agent processes run as a different user from the computer side, so no agent tool can read the signing key, the pin store or the cached copy. On a Mac the separate user is recommended, not required; the rule it backs is required everywhere: no agent tool may read a signing key, at any level, Full included (design note §3, its requirements table).

## Consequences

### Positive

- File edits and shell commands need no round trip, and everything with authority beyond the computer is decided off it.
- A computer someone takes over can ignore its own checks, but it holds no space credentials and cannot forge a copy or raise a level.
- A Mac uses the same payloads by function call, so there is one design, not two.

### Negative

- A taken-over computer can still do anything its own operating system rights allow, inside the lease. The copy keeps honest computers honest; it does not stop a dishonest one.
- A dropped connection lets a turn run on for up to five minutes under rules it already had.
- Signing, renewing and acknowledging copies is new machinery on both sides, with its own tests.
