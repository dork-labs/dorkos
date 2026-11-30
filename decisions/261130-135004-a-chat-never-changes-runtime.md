---
id: 261130-135004
title: A chat never changes runtime; continuing on another runtime is a new chat with a saved link back
status: proposed
created: 2026-11-30
spec: null
superseded-by: null
amends: ['0255']
---

# 261130-135004. A chat never changes runtime; continuing on another runtime is a new chat with a saved link back

## Status

Proposed (architect, 2026-11-30), from a design the agent-team lead settled the same day. It is accepted when the first step below (the composer's runtime change on a started chat) merges with its proof.

**Amends** [0255](0255-per-session-runtime-in-session-metadata-table.md), which stays Accepted. That record says a chat's runtime is written once. This one says what happens when work has to go on somewhere else.

## Context

Two needs meet the same wall.

- **An agent's accounts run out.** A room seat moves only to another account on the same runtime. When none is left, its turn waits, even if the person has a working account on another runtime. A person's own chat can be carried to another runtime's account, but only from Claude Code, and only when the fleet-wide switch for it is on.
- **A person wants another runtime mid-chat.** The composer lets you pick a runtime only before the chat starts.

A chat's id is the runtime's own transcript id: each runtime owns its sessions and DorkOS keeps no transcript store of its own (ADR [0310](0310-runtime-owned-session-storage-aggregated-listing.md)). A chat's runtime is written once (ADR 0255). Run records key on the chat (ADR [261124-150517](261124-150517-turns-survive-restarts-run-record-outbox-capped-recovery.md)), and the planned computer binding will too (spec `space-computer-contract` §6.3). So one chat cannot be handed to a second runtime without two runtimes claiming one history.

The carry-over of a chat (`services/session/fleet/carry-over.ts`) already solves the same problem: it starts a new chat that carries a summary of the old one. Its summary is put together from the transcript and the workspace's git facts, and no model writes it. Today it reads only Claude Code's transcripts.

## Decision

1. **A chat never changes runtime.** No code rewrites a chat's runtime, and no chat id is reused on a second runtime. ADR 0255 stands, and this record adds no exception to it. (The one rebind 0255 already names keeps the same runtime and changes only the computer it is reached through.)
2. **Continuing elsewhere is a new chat with a saved link back.** The new chat starts on the other runtime with a summary of the old one, not a copy of its transcript. The old chat stays readable. Each shows where the other is.
3. **The link is space data.** One row per new chat: the new chat (the key), the chat it continues, why (a person asked, or the account ran out), the runtime it came from and the one it went to, when, and who. It is written in the same transaction as the new chat's first start, and it follows the new chat's id when that id is replaced by the runtime's own. Today the carry-over keeps only a pointer on the old chat to the new one. The link becomes the one record, and that pointer is read from it; there is no second link. It sits beside session metadata today, with a ticket naming its move to the space store (ADR [261122-173853](261122-173853-one-space-model.md)).
4. **One start path.** Both moves start the new chat through the existing carry-over launch and the turn port. Nothing here adds a way to start a turn.
5. **A person may change runtime on a started chat.** The composer asks them to confirm, in words that say a new chat starts and gets a summary, not the full history. Their pick is the approval. The change starts no turn: the summary is saved with the new chat and goes with the person's first message there.
6. **An agent moves across runtimes on its own only where a person opted in, per agent, by naming the runtime.** The setting lives with the agent and is off until set. Changing it is a change to how the agent runs, so it joins the fields a person approves on a card (`operator.update_agent_execution`). The choice is made at admission (`services/runs/admission.ts`), which DOR-5190 makes the one place that picks a turn's account: accounts on the same runtime first, then the named runtimes. The fleet-wide switch that lets work cross runtimes stays as the outer gate: when it is off, nothing crosses on its own, whatever an agent's setting says.
7. **The running mode crosses by its trust stop, and never rises.** Each runtime declares which of its modes stands at which stop. The new chat starts at the old chat's stop, capped as a cross-runtime carry-over is capped today (`carry-over-power.ts`), in the new runtime's mode for that stop. When the new runtime declares no mode at that stop or below it, there is no move: the turn waits as it does today. This is stricter than today, where such a move goes ahead with no mode written. One function holds this rule for every start that crosses runtimes.
8. **The summary never asks the old runtime for a turn.** The old runtime may be the one that is out. The summary is put together, with no model call on the old side, from the old runtime's message history and the workspace's git facts, as the carry-over does today for Claude Code. Reading history from the other runtimes for this is new work, and the automatic move is not built until it is proven for each runtime an agent can move from.
9. **No moving back and forth.** After a move the seat stays on the new chat. It returns to its home runtime only when a new chat starts anyway.
10. **A room says what happened, once.** The line is written from the saved link, keyed so a restart cannot write it twice.
11. **The earlier chat is read, not copied.** No new tool. The chat-read capability (`chat.read`) gains one rule: the next chat in a link may read the chat before it. The read pages, marks its output as text from outside, and says plainly when the old transcript is gone or its runtime is signed out.
12. **Same computer only.** Continuing on a runtime of another computer changes where an agent is placed. That belongs to the contract between a space and a computer, not to this record.

Order: the composer's change first, since it needs no pick. The automatic move comes after DOR-5190 builds the one decision point for accounts, summary proof first. The read rule comes with the chat-read capability.

## Consequences

### Positive

- A person with a working account on another runtime is no longer stuck waiting.
- One history has one owner. Nothing has to translate a transcript between runtimes.
- Both moves reuse a start path that already has its restart rules and proofs.

### Negative

- The new chat knows a summary, not every word. An agent that needs more has to read the earlier chat.
- A person sees two chats where they may have expected one. The links between them have to be easy to find.
- Runtimes differ in tools and models, so a moved agent may work differently. This is why the person names the runtime.

## Alternatives considered

- **Rewrite the chat onto the new runtime, keeping its id.** Rejected. It breaks the written-once rule that run records and the computer binding rely on, and it would need DorkOS to hold or convert transcripts, which ADR 0310 ruled out.
- **Copy the transcript into the new runtime.** Rejected. Each runtime's transcript has its own shape, tool calls do not carry across, and a copy is a second history that can drift.
- **Only the fleet-wide yes/no switch, with DorkOS picking the runtime for every agent.** Rejected as the whole answer. The person knows which runtime's tools and models fit each agent's work, so the switch stays as the outer gate and the agent's own setting names the runtime.
- **Move back as soon as the home runtime has room.** Rejected. Each move costs a summary, so going back and forth loses context every time.
