---
slug: chat-continues-on-another-runtime
id: 261130-135314
created: 2026-11-30
status: specified
tracker: DOR-5552 (B), DOR-5553 (A), DOR-5554 (C)
---

# Continue a chat on another runtime

**Status:** Specified. Not implemented. This document plans the work; no code lands with it.
**Linear:** DOR-5552 (B, a person changes runtime on a started chat), DOR-5553 (A, an automatic move when a runtime is out; blocked by DOR-5190), DOR-5554 (C, the new chat reads the old one).
**ADR:** `261130-135004`, a chat never changes runtime (`decisions/261130-135004-a-chat-never-changes-runtime.md`, proposed in #4776; it amends ADR 0255). Where this spec and the ADR disagree, the ADR wins.
**Builds on:** [`claude-account-fleet`](../claude-account-fleet/02-specification.md) D9 ("Carry-over"), [`turns-survive-restarts`](../turns-survive-restarts/02-specification.md) §3.5 (admission).
**Code read at:** `ca7ff8f105`, the base of this branch. Every `path:line` below was checked there.

Paths are under `apps/server/src/` unless they start with `apps/`, `packages/` or `specs/`.

## The short version

- **A chat never changes runtime.** To go on with the work somewhere else, DorkOS starts a new chat and saves a link back to the old one.
- **A person can do this from the composer (B).** They pick another runtime on a started chat, confirm, and get a new chat with a summary of the old one.
- **DorkOS can do it on its own (A), but only if a person said so.** The fleet-wide switch must be on, and the agent's own setting must name the runtime. Either missing, no move.
- **The new chat can read the old one (C).** One new rule on `chat.read`, which is already built. No new tool.
- **One way to start.** Every move starts through the carry-over launch that already exists. There is no new way to start a turn.
- **Same computer only.** Moving to another computer is a placement change, not this.

## 1. What the person sees

### B. Changing runtime in the composer

1. On a started chat, the runtime chip in the status line stays a menu. Today it turns read-only once a chat starts.
2. Picking another runtime asks first: "Starts a new chat on Claude Code. It gets a summary of this one, not its full history."
3. On confirm, DorkOS makes the new chat and opens it. Nothing runs yet. The summary goes along with the person's first message there.
4. The old chat stays readable. It shows "Continued on Claude Code" with a link. The new chat shows "Continued from Codex" with a link.

The person's pick is the approval. No approval card is shown.

### A. An automatic move when a runtime is out

1. An agent's runtime runs out of usage, and no other account on that runtime can take the turn.
2. If the fleet-wide switch is on and the agent's setting names another runtime, DorkOS starts a new chat there, with a summary.
3. The room, if any, gets one line: "@ana moved to Claude Code because Codex was out."
4. Both chats show the same "Continued on" and "Continued from" links as in B.

If the switch is off, or the agent names no runtime, nothing moves. The turn waits for the reset, as it does today.

### C. Reading the old chat

The new chat may read the chats it continues, all the way back along the links, for the same agent only. It reads in pages. If the old transcript is gone, or its runtime is signed out, the read says so in plain words instead of failing quietly.

## 2. The rule

**A chat never changes runtime.** Going on elsewhere is a new chat with a saved link back. An automatic move to another runtime needs a person's opt-in for that agent, naming the runtime (ADR `261130-135004`).

Why: a runtime owns its own transcript (ADR 0310), and a chat's runtime is written once (ADR 0255). One chat on two runtimes would have two half-histories. A new chat with a link keeps each record whole.

## 3. One start path

Both B and A start the new chat through `carryOverSession` (`services/session/fleet/carry-over.ts:330`). It already does most of what a move needs:

- It supports another runtime. `request.targetRuntime` picks it, and the target picks its own model and effort (`carry-over.ts:416-433`).
- It writes the new chat's settings row before anything runs (`:420`).
- It builds the seed with no model call: the advisor's seed, else the default summary (`gatherCarryOverSummary`, `carry-over-summary.ts:257`).
- It carries the old chat's marks onto the new one (`:441`).
- It starts the turn. At `ca7ff8f105` that is `dispatchSessionMessage` (`:442`). #4760 (DOR-5511, step T6e of `turns-survive-restarts`, open when this was written) moves it onto the turn port: `startCarriedTurn` in `services/session/fleet/carry-over-launch.ts`. **That is the one start path for B and A.** Nothing for this spec is built beside the turn port.

What changes:

- **A source with no limit.** Today the source is a `StoredSessionLimit` (`carry-over.ts:87`). B has no limit. The source becomes the chat itself, with the limit as an optional part. The summary leaves out the limit lines when there is none.
- **A start with no turn (B only).** B prepares the new chat (settings row, seed, marks, link) but sends nothing. The saved seed goes with the person's first message, through the same turn port. A keeps today's send.
- **A source on any runtime.** Today a carry-over starts only from Claude Code (`SOURCE_RUNTIME`, `carry-over.ts:61`), and the summary's transcript pointer uses Claude Code's path rule (`:157`). A Codex or OpenCode source needs its own history read (§8) and its own pointer, or none.

No new route, tool or launcher starts a turn for a move.

**B's saved seed.** The seed is saved with the new chat, in the same transaction as the link, so a restart keeps it. It is used exactly once: it is taken in the same transaction that accepts the person's first message there. A second message never carries it again, and two first messages sent at once carry it once.

**B leaves two live chats.** The old chat still takes messages; nothing locks it. A person may fork the same chat again. The old chat's "Continued on" line then shows the newest new chat and counts the rest ("Continued on Claude Code, and 1 more").

## 4. The mode crosses by trust stop, and never rises

There is no table of runtime pairs. Each runtime declares which of its modes stands at which trust stop, and the mode crosses by that stop (`carry-over-power.ts`):

1. Read the old chat's mode as its stop, through the old runtime's declared modes (`carriedStop`, `carry-over-power.ts:37`).
2. Cap it as a cross-runtime carry-over is capped today: never above `act` (`CROSS_RUNTIME_STOP_CAP`, `:29`; `:43`).
3. Start the new chat at the new runtime's mode for that stop, or for the nearest stop below it.
4. **If the new runtime declares no mode at that stop or below, there is no move.** In A, the turn waits, as today. In B, the menu shows that runtime as unavailable for this chat.

Step 4 is stricter than today. `crossRuntimePermissionMode` (`:55`) falls back to the target's most restrictive mode, and writes no mode at all when the target declares none; both cases move today. After this change they do not.

One function holds this rule for every start that crosses runtimes, so a move and any other cross-runtime start never disagree about a mode.

## 5. The link

One row per new chat. It is **space data**.

| Field        | What it holds                        |
| ------------ | ------------------------------------ |
| to chat      | the new chat (the key)               |
| from chat    | the chat it continues                |
| why          | `person` (B) or `account_out` (A)    |
| from runtime | the old chat's runtime               |
| to runtime   | the new chat's runtime               |
| when         | the time of the move                 |
| who          | the person who picked, or DorkOS (A) |

- **The one record.** Today carry-over keeps only a forward pointer on the old chat: its plan becomes `continued` with the new chat's id (`pointAtNewSession`, `carry-over.ts:297`, written to the `plan` column of `session_limits`, `packages/db/src/schema/session/session-limits.ts:17`). The link becomes the one record, and that pointer is read from it. There is no second link.
- **Same transaction.** The link is written in the same transaction as the new chat's first start (B: its creation). A move with no link, or a link with no chat, cannot happen.
- **It follows the new chat's id.** When the runtime replaces the new chat's id with its own, the link moves with it, at the same point carry-over rekeys its reservation today (`carry-over.ts:485`).
- **Where it lives.** Beside the session metadata on this computer, for now. Because it is space data, its first pull request files a ticket that names its move to the space store (ADR `261122-173853`).

The "Continued on" and "Continued from" lines, and A's room line, are drawn from this row.

## 6. Who may move on their own

Two gates, both needed for A:

- **The fleet-wide switch** (`crossRuntimeFallback` in flow's fleet settings, off by default; see `packages/shared/src/__fixtures__/flow-fleet-conformance/fleet-policy.cases.json`) stays the outer gate. Off means nothing crosses runtimes on its own, whatever an agent's setting says. Today the switch reaches core only through the advisor's ranking. Once DOR-5190 builds the pick, admission reads the switch itself, so the gate holds with or without the advisor.
- **The agent's own setting** names the runtime or runtimes it may move to. It lives with the agent (`agent.json`) and is off until a person sets it. Changing it changes how the agent runs, so it joins the fields a person approves on the `operator.update_agent_execution` card (`AGENT_EXECUTION_FIELDS`, `services/core/operator/agent-execution.ts:50`).

B needs neither: the person's own pick is the approval.

## 7. No ping-pong

After a move, the seat stays on the new chat. It goes back to its home runtime only when a new chat starts anyway (a new conversation, a schedule's next run). DorkOS never moves a chat back when the first runtime's usage returns.

**A room seat follows the move.** After A, the room's session row (`room_sessions`, `packages/db/src/schema/rooms.ts:1025`) points the seat at the new chat, so the room's next turn lands there.

## 7a. A's launch: once, unattended, under the cap

- **One move per decision.** The move has its own key: the run admission decided it for, or the limit episode (today's in-flight marker keys a carry-over by session and `limit.since`, `services/session/fleet/continue-in-flight.ts:42`, but only in memory). The key is saved before the new chat starts, so a restart after the decision finishes the same move and never makes a second new chat. The room line's key (§5) does not cover this; it only stops a second line.
- **Unattended.** A's first turn has nobody watching, so it runs unattended, as today's automatic carry-over does. Only Claude Code honours the unattended flag today (`claude-account-fleet` D9, second slice). **A runtime that does not honour it cannot be named in an agent's setting until it does** (architect's decision).
- **Under the launch cap.** A counts against the same launch cap as today's automatic carry-over. When the cap is full, there is no move: the turn waits and the choice goes to the person, as today.

## 8. The risk: reading the old runtime's history

The summary never asks the old runtime for a turn. In A the old runtime may be the one that is out. The summary is built on the new side, with no model call on the old side, from:

- the old runtime's `getMessageHistory` (`packages/shared/src/agent-runtime.ts:2154`; carry-over already calls it, `carry-over.ts:164`), and
- the git facts the default summary already gathers.

Carry-over reads only Claude Code transcripts today. Reading history from Codex and OpenCode for the summary is new work, and the part most likely to fail: a runtime that is out or signed out may not give its history back. **Prove it for each runtime a chat can move from**, before building on it. This holds for B too, when the chat being continued is on Codex or OpenCode.

## 9. Same computer only

Both moves start on the computer the old chat ran on. Moving to another computer is a placement change, and belongs to the contract between a space and a computer, not here.

## 10. Order

1. **B first.** No runtime pick is needed. A chat on Claude Code can move as soon as B lands; a chat on Codex or OpenCode moves once §8's proof passes for that runtime.
2. **A after DOR-5190.** The pick lives in admission (`services/runs/admission.ts:166`), the one place DOR-5190 makes for choosing an account: accounts on the same runtime first, then the runtimes the agent names. Start with §8's proof.
3. **C as one rule on `chat.read`** (`services/session/chat-messages/chat-capabilities.ts:230`), which is already built.

## 11. Done when

### B (DOR-5552)

- The runtime chip on a started chat opens its menu (`apps/client/src/layers/features/status/ui/RuntimeItem.tsx:179` no longer stops it once the chat has started).
- Confirming makes a new chat through `carryOverSession`, writes the link and saves the seed, and starts no turn. The person's first message there carries the seed.
- Both chats show their "Continued" line with a working link.
- A runtime with no mode at or below the old chat's stop shows as unavailable and cannot be confirmed.
- A chat on Codex or OpenCode can move only once §8's proof passes for that runtime.
- A test shows the link and the new chat are written together or not at all, and that the link follows a rekeyed id.
- Proof: a restart between the fork and the first message keeps the seed, and the first message carries it.
- Proof: two first messages sent at once carry the seed once.
- After a second fork from the same chat, the old chat's line shows the newest new chat and counts the rest.

### A (DOR-5553)

- §8's proof passes for each runtime an agent can move from: a summary built only from `getMessageHistory` and git facts, with no call to the old runtime's model.
- The per-agent setting lives in `agent.json`, names the runtimes, is off until set, and is one of `AGENT_EXECUTION_FIELDS`.
- Admission reads the fleet-wide switch itself, not through the advisor's ranking.
- Proof: with the switch off and an agent setting that names a runtime, the agent runs out and nothing moves. The turn waits.
- Admission tries the same runtime's accounts first, then the named runtimes, in order.
- No mode at or below the stop: no move, and the turn waits.
- The room line is written once per move, keyed by the link row.
- Proof: a restart after admission decides a move, and before the new chat starts, ends with one new chat, not two.
- A runtime that does not honour the unattended flag cannot be saved in the agent's setting.
- With the launch cap full, there is no move and the turn waits.
- After the move, the room's next turn for that seat lands in the new chat.
- After a move, nothing moves the chat back.

### C (DOR-5554)

- `chat.read` lets a chat read every chat behind it in its line of links, back to the first, and only for the same agent. It opens no other chat it could not read before.
- The reader mark applies as it does to any other chat's words: when a chat in the line ever held outside text, the reading turn is marked (`markCallerTurnOutsider`, `services/session/chat-messages/chat-capabilities.ts:346`).
- It pages in a total order with an opaque cursor.
- Its output is marked as words from outside.
- It says plainly when the old transcript is gone or its runtime is signed out.
