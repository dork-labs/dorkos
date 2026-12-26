/**
 * Zod schemas for rooms — channels, DMs and threads (spec `rooms`, ADR
 * 260726-170125).
 *
 * A room is a membership-scoped durable stream: a roster of authors, an
 * append-only log of entries, and nothing else. It is deliberately NOT a
 * session — three agents in a room are three sessions posting onto one stream,
 * each keeping its own runtime binding (ADR-0255).
 *
 * Two reuses are load-bearing and must not be forked here:
 *
 * - `responseMode` is {@link ResponseModeSchema} from `mesh-schemas.ts`. The
 *   manifest value is an agent's default; a membership carries the per-room
 *   override. Same enum, second scope.
 * - Ephemeral signals are {@link SignalTypeSchema} from
 *   `relay-envelope-schemas.ts`. Typing and presence in a room are the same
 *   vocabulary they already are on the relay.
 *
 * @module shared/room-schemas
 */
import { z } from 'zod';
import {
  CanvasChannelDeclarationSchema,
  CanvasChannelNotificationSchema,
} from './canvas-channel-schemas.js';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { ForwardViaSchema } from './chat-messages.js';
import { ROOM_TURN_LIMIT_BOUNDS } from './config-schema.js';
import { ResponseModeSchema } from './mesh-schemas.js';
import { SignalTypeSchema } from './relay-envelope-schemas.js';
import { UiCanvasContentSchema } from './schemas.js';
import { SessionActivitySchema, type SessionActivity } from './session-stream.js';
import { stripStrayFlagLetters } from './untrusted-text.js';

extendZodWithOpenApiOnce();

// === Enums ===

/**
 * The two shapes a room takes.
 *
 * There is no `thread` member and there is not going to be one: a thread is a
 * relation between entries in one room's log, carried by `RoomEntry.parentEntryId`
 * / `threadRootEntryId`, and a room list never contains one (ADR 260728-022013).
 */
export const RoomKindSchema = z.enum(['channel', 'dm']).openapi('RoomKind');

export type RoomKind = z.infer<typeof RoomKindSchema>;

/** What kind of thing an author is. `system` is the room's own voice. */
export const AuthorKindSchema = z.enum(['human', 'agent', 'system']).openapi('AuthorKind');

export type AuthorKind = z.infer<typeof AuthorKindSchema>;

/**
 * Where an author is: on this machine, or on a platform outside it
 * (chats-as-channels spec §4.3).
 *
 * **Derived from the stored author's natural key, never from whatever relay
 * subject happens to be in scope when a roster is rendered.** A key is written
 * once, at mint, and is the only honest source: render-time derivation would
 * make the origin of a two-year-old entry depend on which message is being
 * processed right now, and an entry whose provenance can change is not evidence.
 *
 * `'local'` for the operator, for agents and for the room's own system voice.
 * `{ platform }` — `'telegram'`, `'slack'` — for anybody whose key starts
 * `platform:`. The platform name is a LABEL: it renders outside the untrusted
 * fence, so every reader passes it through `sanitizeIdentity` like any other.
 *
 * The distinction is a security boundary, not decoration: it is the difference
 * between "a person on this machine wrote this" and "a stranger on the internet
 * wrote this" (spec §9).
 */
export const AuthorOriginSchema = z
  .union([
    z.literal('local').describe('This machine: the operator, an agent, or the room itself.'),
    z
      .object({ platform: z.string().min(1) })
      .describe('Outside this machine, on the named platform.'),
  ])
  .openapi('AuthorOrigin');

export type AuthorOrigin = z.infer<typeof AuthorOriginSchema>;

/**
 * A durable log entry is either something someone said (`post`) or something
 * the room reports about itself (`notice`).
 */
export const RoomEntryKindSchema = z.enum(['post', 'notice']).openapi('RoomEntryKind');

export type RoomEntryKind = z.infer<typeof RoomEntryKindSchema>;

/**
 * The receipt the room puts on a person's message for each agent picked to
 * answer it, and takes off when that agent's turn ends (DOR-2823). The room's
 * alone: an agent cannot put it on or take it off itself.
 */
export const ROOM_RECEIPT_EMOJI = '👀';

/**
 * Why the room is speaking in its own voice. Kept to the cases that actually
 * write a `notice`; a new member-facing event earns a new code here rather than
 * a free-text convention.
 *
 * - `cascade_stopped` — the back-and-forth hit its automatic-reply depth.
 * - `budget_reached` — the room hit its cap on automatic turns for the window.
 *   Separate from the cascade guard on purpose: that one bounds ONE
 *   conversation, this one bounds the room whoever the caller claims to be.
 * - `agent_busy` — the agent's session was already being written to, so the
 *   trigger was skipped. Nothing is wrong with the agent; it was just occupied.
 * - `turn_failed` — the agent started answering and the turn ended in an error,
 *   or it never finished at all.
 * - `agent_gone` — the member's project folder no longer holds the agent it was
 *   added as: nothing is registered there, or a DIFFERENT agent is. No turn ran
 *   and none ever will until somebody re-registers it, which is why this is its
 *   own code rather than `turn_failed` — nothing failed, and there is no session
 *   to go and look at (ADR 260801-003051).
 * - `agent_unavailable` — the room could not bind a session for this agent before
 *   a turn ever started, almost always brief database contention on the
 *   `(room, agent)` session row. Its own code rather than `turn_failed` because
 *   no turn ran and there is no session to point a reader at yet — the same
 *   reasoning that gives `agent_gone` its own code, and the same shape: damped
 *   per `(room, agent, reason)` rather than treated as one more distinct error
 *   (DOR-1206).
 * - `runtime_gone` — the agent answers in this room through a program (Claude,
 *   Codex, OpenCode) this server is not running any more, and the conversation
 *   is pinned to it: a room keeps one session per `(room, agent)` and a session
 *   never changes hands, so every turn is refused rather than resumed on a
 *   program holding none of that history (ADR-0255, DOR-764). Its own code
 *   rather than `turn_failed` for the reason `agent_gone` has one — no turn ran,
 *   there is no session to go and read, and nothing changes until a person acts
 *   — and the line names WHICH program and both recoveries, because until
 *   DOR-1720 that was folklore rather than something the room ever said.
 * - `agent_paused` — somebody paused this agent everywhere (spec `audit-trail`
 *   PR5), so the room started no turn for it. Said once per pause in a room,
 *   and again only to a person who asks it directly; nothing it missed is
 *   replayed when the pause is lifted.
 * - `agent_left` — the message was gathered and a turn was owed for it, and by
 *   the time that batch came round the member was no longer in the room. Its own
 *   code rather than `agent_gone` because the agent is fine — it is still
 *   registered, still answering everywhere else, just not a member here any
 *   more — and the remedy is to add it back rather than to re-register it. It
 *   exists because `PostToRoomResponse.triggered` names the agents the room asked
 *   for, and a promise the room quietly drops is the shape the conduct rules
 *   forbid (DOR-786).
 * - `awaiting_approval` — the agent's turn STARTED and then stopped, waiting for
 *   a person: a tool approval, a question it asked, or an MCP prompt. All three
 *   park the turn until somebody answers in that agent's own session, and the
 *   one code covers all three because what a reader has to do about them is
 *   identical. Without it a room shows nothing at all while an agent waits, and
 *   the prompt auto-denies ten minutes later — the 2026-07-31 incident, where
 *   agents were silent for up to forty-one minutes with nothing written
 *   anywhere (DOR-784).
 * - `halted` — somebody stopped work here. A control action, never inferred from
 *   anything anybody typed (room-participation spec §10.4). It comes in two
 *   scopes and `subjectAuthorId` is the tell: **absent** means the whole room was
 *   stopped, **present** names the one agent that was
 *   (`specs/room-per-agent-stop`). Both are written by the same log, damped on
 *   different keys.
 * - `addressing_changed` — DorkOS itself changed when the agents in this room
 *   answer. The only code not written by `rooms/notices/notice-copy.ts`: migration 0039 wrote
 *   it once, into every channel whose members it moved from `mention-only` to
 *   `engaged` (room-participation spec §9.4). A widening nobody asked for has to
 *   say so, because absence is never consent.
 * - `bridge_blocked` — a bridge delivery was refused by the reply/initiate
 *   consent switch, or by a provenance misclassification after a restart
 *   (chats-as-channels spec §6.6). Names the switch and where it lives.
 * - `bridge_undelivered` — a bridge delivery exhausted its retry budget; the
 *   entry is intact in the room log and eligible for the catch-up scan when
 *   the adapter reconnects (spec §6.1, §10.1).
 * - `bridge_rate_limited` — `ingest` refused an inbound message past the
 *   per-chat rate ceiling; nothing was written for it (spec §5.2 step 2).
 * - `bridge_second_agent_refused` — `RoomService.addMember` refused a second
 *   agent on a bridged room (spec §3.4, D-6 Q3): outbound consent is per
 *   binding, so a second agent's replies would have no gate that names them.
 * - `bridge_history_note` — posted once when a chat is bridged, saying where the
 *   conversation's earlier history lives (chats-as-channels spec §7.3). The
 *   pointer variant is written when an existing session is adopted (its own
 *   transcript holds the earlier messages); the pointer-less variant when the
 *   bridge starts fresh. Either way the room log does NOT gain the old messages,
 *   and the notice says so — the platform gives bots no history to import.
 * - `room_archived` — an agent put this channel away with `archive_room` (spec
 *   `agent-permissions` D12). Written just before the archive lands, because an
 *   archived room takes no new entries; it names who did it and says the person
 *   can bring the room back.
 * - `agent_reseated` — an agent's seat here moved to a fresh session and it
 *   carried on: its account ran out or nearly did and it continued on another
 *   one, somebody moved it, or its earlier session had expired. Quiet, with the
 *   agent as subject; in a room with outsiders it names no account. Nothing is
 *   wrong and nobody needs to act, which is why it is not `turn_failed`.
 * - `handle_changed` — a person gave an agent here a new handle (DOR-3156).
 *   Quiet, with the agent as subject; it names the old handle and the new one,
 *   because the reader's next mention is what changes. A bridge never sends it.
 * - `handoff_shared` / `handoff_declined` — an agent's chat here asked its seat in another room
 *   to post something (DOR-3397), and the seat did, or did not and said why. Written in the
 *   room the draft came from, with the agent as subject.
 * - `schedule_missed` / `schedule_failed` — a schedule's runs were missed while
 *   this computer slept, or it failed (or was blocked) twice in a row
 *   (DOR-4078, DOR-4073). Missed is quiet; failed waits on the reader.
 *
 * **This four-code addition is the one non-additive change in the whole
 * chats-as-channels feature (spec §11.2, A11.1).** Widening an enum is not
 * additive for a client that already parses this schema: a build pinned to the
 * eight codes above fails to parse ANY room that contains one of the four new
 * ones, the moment a bridge writes its first notice — not just a room it
 * bridges itself. That is acceptable only because the client and server ship
 * from this same repo in lockstep; it must be called out explicitly in the
 * OpenAPI diff review and in the feature's changelog fragment rather than
 * passed over as "just four more enum values."
 */
export const RoomNoticeCodeSchema = z
  .enum([
    'cascade_stopped',
    'budget_reached',
    'agent_busy',
    'turn_failed',
    'agent_gone',
    'agent_unavailable',
    'agent_left',
    'runtime_gone',
    'agent_paused',
    'agent_declined',
    'awaiting_approval',
    'halted',
    'addressing_changed',
    'bridge_blocked',
    'bridge_undelivered',
    'bridge_rate_limited',
    'bridge_second_agent_refused',
    'bridge_disconnected',
    'bridge_agent_swapped',
    'bridge_history_note',
    'room_archived',
    'agent_reseated',
    'handle_changed',
    'files_set_up',
    'handoff_shared',
    'handoff_declined',
    'schedule_missed',
    'schedule_failed',
  ])
  .openapi('RoomNoticeCode');

export type RoomNoticeCode = z.infer<typeof RoomNoticeCodeSchema>;

/**
 * The notice codes whose words send the reader to the subject agent's session —
 * "Open Ana's session to see what went wrong" (`turn_failed`), "Open Ana's
 * session to answer" (`awaiting_approval`).
 *
 * A line that tells somebody to go somewhere has to take them there, so a client
 * draws a link to that session beside every notice with one of these codes
 * (DOR-2077). The link is resolved from `subjectAuthorId` and the room's session
 * bindings when it is drawn, never stamped on the entry: a room rebinds an
 * agent's session after every turn, so an id written into the log would go stale
 * (DOR-1974). The server's notice-copy test pins the other direction — a notice
 * that says "Open …'s session" and is missing from this list fails it.
 */
export const SESSION_POINTER_NOTICE_CODES: readonly RoomNoticeCode[] = [
  'turn_failed',
  'awaiting_approval',
];

export { sessionPointerPhrase, SESSION_POINTER_PATTERN } from './room-session-pointer.js';

// === Authors ===

/**
 * A stable, opaque handle for one agent, derived from its `agentPath`.
 *
 * It exists so a reader can ask "which agent is this author?" without the
 * server putting a home-directory path in front of every member of a room
 * (ADR 260726-170126). Comparing rendered names was the only alternative, and a
 * display name is a label: two agents can share one, and renaming an agent
 * silently changes the answer.
 *
 * Deliberately a plain FNV-1a fold rather than a hash from `node:crypto`: this
 * has to be computable synchronously on BOTH sides — the browser's only digest
 * API is async, which cannot be used from a render pass. It is an identity
 * token, not a security boundary; the privacy property it buys is simply that
 * no path is on the wire.
 *
 * @param agentPath - Absolute path to the agent's project directory.
 * @returns A 16-character lowercase hex handle, stable for that path forever.
 */
export function agentAuthorRef(agentPath: string): string {
  // Two independent FNV-1a-32 folds (different offset bases) concatenated, so
  // the handle is 64 bits wide rather than 32 — collisions across the handful
  // of agents on one machine are then not worth reasoning about.
  const fold = (offset: number): string => {
    let hash = offset >>> 0;
    for (let i = 0; i < agentPath.length; i++) {
      // UTF-16 code units, not UTF-8 bytes — this is not claiming to be the
      // canonical FNV-1a of the string, only to be the same function on both
      // sides. Its output is pinned byte-for-byte by a test.
      hash ^= agentPath.charCodeAt(i);
      // FNV prime 16777619, via shifts so the product stays inside 32 bits.
      hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  };
  return `${fold(0x811c9dc5)}${fold(0x01000193)}`;
}

/**
 * How many participants a group message names before it starts counting.
 * Three fits a sidebar row; the fourth is what would truncate mid-word.
 */
const NAMED_PARTICIPANTS = 3;

/**
 * What to call a direct message, from the people in it.
 *
 * One name is a one-to-one. Beyond that it reads as a list, and past
 * {@link NAMED_PARTICIPANTS} it names the first few and counts the rest — a
 * sidebar row is one line, and a title long enough to need an ellipsis tells a
 * reader less than "and 3 others" does.
 *
 * A title is a label, not an identity: the server matches a conversation on its
 * member set (`RoomService.createRoom`), so renaming one later never splits it
 * and two DMs can share a name without confusing anything but a person.
 *
 * **It lives on the wire contract because both ends compute it**
 * (`sidebar-simplification` spec D2). The app names a group message when it
 * opens one; the server re-derives the same string when an agent is added, so a
 * title nobody typed keeps up with the roster it was made from
 * (`RoomService.addMember`). Two copies of this rule would be two spellings of
 * one title, and the server's rename would then read as somebody else's edit.
 *
 * @param names - The participants' display names, in the order they were picked.
 * @returns The title, or an empty string for no names — which the caller should
 *   never reach, because a conversation with nobody in it is not one.
 */
export function directMessageTitle(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0] ?? '';
  if (names.length <= NAMED_PARTICIPANTS) {
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }
  const rest = names.length - NAMED_PARTICIPANTS;
  return `${names.slice(0, NAMED_PARTICIPANTS).join(', ')} and ${rest} ${
    rest === 1 ? 'other' : 'others'
  }`;
}

/**
 * Every ordering of a short list.
 *
 * @param items - The list to permute.
 */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ])
  );
}

/**
 * Whether a direct message's title is one {@link directMessageTitle} wrote from
 * these names, rather than one a person typed.
 *
 * It is the whole of the rule that decides whether the server may re-title a
 * group message when somebody joins it (`sidebar-simplification` D2, DOR-772):
 * a title nobody typed keeps up with its roster, and a title somebody chose is
 * never touched. When in doubt it answers `false` — leaving a name alone is the
 * recoverable mistake.
 *
 * **Order-insensitive up to {@link NAMED_PARTICIPANTS}, and it has to be.** The
 * cockpit names a conversation in the order the agents were picked; the server
 * reads a roster back oldest-first with the author id breaking the tie a seeded
 * roster always has (`RoomStore.listMembers`), which is not that order. Compared
 * as one string, "Ana and Kai" would read as a person's rename about half the
 * time. Beyond three names the title stops naming everybody ("… and 2 others"),
 * so there the comparison is the plain one and a differently-ordered title is
 * simply left alone.
 *
 * @param title - The room's current title.
 * @param names - The display names the title would have been made from.
 */
export function isDirectMessageTitleDerived(title: string, names: readonly string[]): boolean {
  if (names.length === 0) return false;
  if (names.length > NAMED_PARTICIPANTS) return title === directMessageTitle(names);
  return permutations(names).some((ordering) => directMessageTitle(ordering) === title);
}

/**
 * How an author appears to a reader: the opaque persisted id, enough to render
 * it, and — for an agent — a stable handle to recognise it by. The `naturalKey`
 * behind the id (an agent's `agentPath`) never leaves the server: a room is a
 * shared surface, and a home-directory path is not something to put on the wire
 * (ADR 260726-170126).
 *
 * `displayName`, `emoji`, `color` and `imageUrl` are all the same thing — a
 * render cache, refreshed by a resolve whose caller actually knows the field.
 * For the three avatar fields that means "the caller passed one"; for
 * `displayName` it also means the name is not an agent's slug where its manifest
 * says otherwise, so an identity token minted under a slug cannot rename a live
 * agent (DOR-1264). None of them is ever the key, and nothing may look an author
 * up by one.
 *
 * **`handle` is the exception, and it is the only one.** It IS a key: unique
 * across this install by index, written once at mint, and the single string that
 * addresses this author. It replaced `mentionHandle`, which was the same idea
 * computed per roster because a display name a member quietly answered to could
 * belong to somebody else. Under a unique handle, ownership is not
 * roster-relative any more — the author who has it is the author it reaches,
 * everywhere, with no map (spec `handles` S5).
 */
export const AuthorRefSchema = z
  .object({
    id: z.string().min(1).describe('Opaque author id (ULID). Stable across agent re-registration.'),
    kind: AuthorKindSchema,
    displayName: z.string().min(1),
    emoji: z
      .string()
      .optional()
      .describe('Render cache: the emoji avatar, when the author has one.'),
    color: z
      .string()
      .optional()
      .describe('Render cache: the identity colour, when the author has one.'),
    nickname: z
      .string()
      .optional()
      .describe(
        'Agents only, and only on a room roster: the nickname stored for the agent, which its face is drawn from.'
      ),
    imageUrl: z
      .string()
      .optional()
      .describe(
        "Render cache: the author's photo, when they have one. The fourth field beside `displayName`, `emoji` and `color`, on exactly their lifecycle — refreshed by a resolve whose caller knows it, never a key. Additive: an author with a photo AND an emoji keeps both, and the renderer picks. Source-agnostic: the value is whatever URL the avatar store returned, so it may be server-relative today and absolute tomorrow."
      ),
    agentRef: z
      .string()
      .optional()
      .describe(
        'Agents only: the stable handle from `agentAuthorRef(agentPath)`. Compare this, never a display name.'
      ),
    handle: z
      .string()
      .nullable()
      .describe(
        "This author's address: what to type after an `@` to reach them. Globally unique on this install (case-folded), lowercase, 2–32 characters of `[a-z0-9._-]`, starting and ending alphanumeric. A mention picker inserts it verbatim, so the string written is the string the server resolves. `null` means this author cannot be addressed by `@` at all — a person who has not chosen one yet, or an agent whose name spells nothing legal. Never fall back to the display name: that is not an address, it is unrestricted text, and it routinely contains spaces the mention pattern cannot span."
      ),
    retired: z
      .boolean()
      .optional()
      .describe(
        'True when this is an agent that is no longer on your team — it was unregistered, or its directory now holds a different agent. Its messages keep its name and face; it answers to no `@`, receives no turns, and is on no channel roster (DOR-2095). Absent means active: only a source that asked the liveness question ever sends it, and it is never sent as `false`.'
      ),
  })
  .openapi('AuthorRef');

export type AuthorRef = z.infer<typeof AuthorRefSchema>;

// === Rooms ===

/** Characters a channel slug may use — lowercase, digits, hyphens. */
export const ROOM_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,79}$/;

/**
 * What a bridged room's header and room sheet need about its bridge
 * (chats-as-channels spec §8's badge, §3.4's title subtitle). `null` on an
 * unbridged room.
 *
 * **`visibility` is sourced from the bridge row, which is sourced from
 * Telegram's own `getMe` — never from config, and never inferred from
 * observed traffic.** `null` for a bridged DM (privacy mode is a group-only
 * switch) or before the first check completes; `'partial'` or `'full'`
 * otherwise. This is the exact value `room_context` carries into a turn
 * (`resolveBridgeFraming`, the one function that computes it) — the header
 * badge and the model's own view of the room can never silently disagree,
 * because there is only the one source.
 */
export const RoomBridgeInfoSchema = z
  .object({
    visibility: z
      .enum(['partial', 'full'])
      .nullable()
      .describe(
        "Telegram's privacy-mode switch: 'partial' (mentions/commands/replies only) or 'full' (everything). `null` for a bridged DM, or a group whose first visibility check has not yet completed."
      ),
    platformTitle: z
      .string()
      .nullable()
      .describe(
        "The platform chat's title, sanitized, as recorded when this room was bridged (spec §3.4). A room's own `title` can be renamed afterward without this column moving with it, which is the whole reason to carry it: the room sheet shows this alongside the room's title so the two are never silently different things. `null` for a bridged DM."
      ),
  })
  .openapi('RoomBridgeInfo');

export type RoomBridgeInfo = z.infer<typeof RoomBridgeInfoSchema>;

/**
 * The `wellKnown` key of #team — the one room every install is opened with and
 * the room the cockpit's home tab renders (team-room-home spec D3.1).
 *
 * It lives on the wire contract rather than in the server, because both ends
 * read it: the boot hook opens the room under this key, and the client finds it
 * again by the same key rather than by a slug a person may have renamed. One
 * spelling, one place.
 */
export const TEAM_ROOM_WELL_KNOWN = 'team';

/**
 * What one room may say about its own automatic-reply limits, where every field
 * is nullable and `null` means "inherit whatever Settings says" (DOR-1429).
 *
 * **One definition, two meanings for `null`, and both are honest.** On a room
 * being READ, `null` is the stored state — this room has no opinion, so it
 * follows the install. On an UPDATE, `null` is the instruction that puts a room
 * back into that state, and an ABSENT field leaves whatever is there alone. The
 * shapes are identical because the values are, and one definition is what stops
 * a bound being widened on the write side without the read side noticing.
 *
 * Bounds come from {@link ROOM_TURN_LIMIT_BOUNDS}, the same object the
 * install-wide `rooms.*` config fields are built from, so a room can never be
 * set to a number Settings would refuse.
 */
const roomLimitOverrideFields = {
  turnLimitsEnabled: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      'Whether automatic replies are limited in THIS room. `false` makes it unlimited even when the install limits every other room; `true` keeps it limited when the install does not; `null` inherits `rooms.turnLimitsEnabled`. A room opts out of its own bounds, never out of the install-wide hourly ceiling — that one still applies unless it is turned off in Settings.'
    ),
  maxAgentDepth: z
    .number()
    .int()
    .min(ROOM_TURN_LIMIT_BOUNDS.maxAgentDepth.min)
    .max(ROOM_TURN_LIMIT_BOUNDS.maxAgentDepth.max)
    .nullable()
    .optional()
    .describe(
      'How many replies in a row agents may send each other in this room before it stops them, or `null` to inherit `rooms.maxAgentDepth`.'
    ),
  maxTurnsPerAgentPerCascade: z
    .number()
    .int()
    .min(ROOM_TURN_LIMIT_BOUNDS.maxTurnsPerAgentPerCascade.min)
    .max(ROOM_TURN_LIMIT_BOUNDS.maxTurnsPerAgentPerCascade.max)
    .nullable()
    .optional()
    .describe(
      'How many TURNS any ONE agent may take here, or `null` to inherit `rooms.maxTurnsPerAgentPerCascade`. Progress notes an agent posts mid-turn do not count extra.'
    ),
  maxAutoTurnsPerHour: z
    .number()
    .int()
    .min(ROOM_TURN_LIMIT_BOUNDS.maxAutoTurnsPerHour.min)
    .max(ROOM_TURN_LIMIT_BOUNDS.maxAutoTurnsPerHour.max)
    .nullable()
    .optional()
    .describe(
      'The most automatic replies this room may run in an hour, or `null` to inherit `rooms.maxAutomaticTurnsPerRoomPerHour`. There is no per-room twin of the install-wide hourly total: that one bounds the whole install and is set in Settings alone.'
    ),
} as const;

export const RoomSchema = z
  .object({
    id: z.string().min(1),
    kind: RoomKindSchema,
    slug: z.string().nullable().describe('Channels only. Unique among non-archived channels.'),
    title: z.string().min(1),
    topic: z.string().nullable(),
    archived: z.boolean(),
    ambientMaxEntries: z
      .number()
      .int()
      .min(0)
      .describe(
        'How many entries of ambient history a turn in this room replays at most, oldest dropped first (room-participation spec §8.3). A bound on what one turn reads, never on the log — a room never forgets what was said, and a turn whose window was trimmed is told so.'
      ),
    wellKnown: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The stable name a room DorkOS itself depends on is found by — `'team'` for the #team channel every install gets at boot — and `null` for every room a person or an agent opened (team-room-home spec D3.1). It is also the tell that this is a SYSTEM room: only the owner may rename or archive one, so a client draws those controls off this field rather than guessing. It never changes, which is what makes it findable after a rename. The server always sends it, `null` included; it is optional only so that the thirty client fixtures that assemble a room by hand need not each carry a field none of them reads. Absent and `null` mean the same thing — an ordinary room."
      ),
    leadAuthorId: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The channel's LEAD: the agent member that answers a person's message nobody else is answering — not @mentioned to anyone, and not part of a conversation with another agent (DOR-2823). It answers whatever its response mode, and steps back when the message @mentions another agent. #team's default agent is its lead. `null` when the room has none. Optional for the same reason `wellKnown` is: client fixtures that assemble a room by hand do not carry a field they never read, and absent means the same as `null`."
      ),
    ...roomLimitOverrideFields,
    createdAt: z.string(),
    lastActivityAt: z.string(),
    bridge: RoomBridgeInfoSchema.nullable()
      .optional()
      .describe(
        'This room\'s bridge, and `null` when it has none. `GET /api/rooms`, `GET /api/rooms/:id` and the room-create responses all populate it, so on any of those `null` means "not bridged" — the sidebar reads it to tell a direct message somebody made by hand from one a bridged private chat projects. Still optional, for the one reason a field like this stays optional: a client fixture that assembles a room by hand need not carry it, and a caller that predates it still parses. Absent means "this source did not say", never `false`.'
      ),
  })
  .openapi('Room');

export type Room = z.infer<typeof RoomSchema>;

/** Longest last-line preview a {@link RoomSummary} carries. */
export const ROOM_LAST_LINE_MAX_CHARS = 120;

/**
 * The most @mentions a {@link RoomSummary} counts in one room. The sidebar draws
 * anything past nine as `9+`, so ten is enough to know it is past nine.
 */
export const ROOM_MENTION_COUNT_CAP = 10;

/**
 * A room as the sidebar reads it: the room, this viewer's unread count, and —
 * for a direct message — who it is with.
 *
 * `unreadCount` is `null` when the viewer is not a member. Unread is a property
 * of a read cursor and a non-member has none — so there is no number to give,
 * and the honest answer is "not applicable" rather than the room's whole entry
 * count dressed up as an unread badge.
 *
 * `participants` is `null` on the same principle: not carried, rather than
 * empty. See its own description for why only a DM carries one.
 */
export const RoomSummarySchema = RoomSchema.extend({
  unreadCount: z.number().int().min(0).nullable(),
  participants: z
    .array(AuthorRefSchema)
    .nullable()
    .describe(
      "Direct messages only: the DM's resolved roster. `null` — never `[]` — for a channel, meaning \"not carried here\". A DM's mark IS whoever it is with, so a sidebar that did not get the roster could only hash the room id and draw a stranger; a DM's roster is whoever one person assembled by hand, which is small enough to ride along on every list. A channel reads as `#slug`, so its roster would be payload nothing renders — and a channel's roster is the one with no ceiling on it."
    ),
  working: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "How many agents are working in this room right now — `0` when nobody is. The server always sends it; it is optional only so a caller that predates it still parses. It is a live read of the dispatcher's claim map at the moment of the request, not stored state, so it is the same fact the `room_presence` stream carries and exists purely so a freshly loaded sidebar draws its dots without waiting for the next republish tick."
    ),
  awaiting: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "How many of this room's turns are stopped, waiting on a person — a tool approval, a question or an MCP prompt — right now. `0` when none are. The server always sends it; it is optional only so a caller that predates it still parses. Read from the server's own session state (a live pending interaction on a session bound to this room), never from anything an agent reports, and a count only: no session, prompt or tool is named. A folded sidebar section keeps a room with one on screen. The `room_awaiting` event carries the same count when it changes."
    ),
  viewerHasPosted: z
    .boolean()
    .optional()
    .describe(
      'Whether the viewer has ever written in this room themselves. Derived from the log on every read, so it cannot drift; membership does not imply it and neither does reading. The server always sends it, and it is optional for the same reason `working` is — a caller that predates it still parses. **Absent means "this source cannot say", never `false`**: a client reads it to decide whether to nudge somebody to say hello, and a missing field read as "never posted" would nudge an operator who has been talking in #team for months.'
    ),
  mentionCount: z
    .number()
    .int()
    .min(0)
    .max(ROOM_MENTION_COUNT_CAP)
    .optional()
    .describe(
      `How many entries above the viewer's read cursor @mention the viewer, thread replies included, counted up to ${ROOM_MENTION_COUNT_CAP}: ${ROOM_MENTION_COUNT_CAP} means "${ROOM_MENTION_COUNT_CAP} or more", since a sidebar draws anything past nine as 9+ and counting further would only cost reads. Counted from the room log, never from notifications, so clearing a notification does not clear it and reading the room does. Absent when the viewer is not a member (there is no cursor to count above, exactly as \`unreadCount\` is \`null\`) and from a source that cannot count it. A person naming themselves is not counted.`
    ),
  lastLine: z
    .string()
    .max(ROOM_LAST_LINE_MAX_CHARS)
    .nullable()
    .optional()
    .describe(
      `The newest top-level message's text as one plain line: basic markdown (code fences, inline code, bold, links) taken out, whitespace collapsed, and cut to ${ROOM_LAST_LINE_MAX_CHARS} characters with no ellipsis added. \`null\` when there is no top-level message with text the viewer may read — a member who is not the owner is never shown a message from before they joined; absent from a source that cannot say. Thread replies are skipped: the room's own last line is what its row stands for.`
    ),
}).openapi('RoomSummary');

export type RoomSummary = z.infer<typeof RoomSummarySchema>;

/** How many people a one-to-one holds: the operator, and the one agent. */
const ONE_TO_ONE_ROSTER_SIZE = 2;

/**
 * The stable handle of the one agent a hand-made 1:1 direct message is with, or
 * `null` when this room is not one.
 *
 * Three things must all be true, and each rules out a room that is genuinely a
 * second place rather than a second door:
 *
 * - **It is a direct message.** A channel is a room whatever its roster.
 * - **Its roster is one agent and the operator, and nobody else.** Two agents is
 *   a group message — a conversation with no session behind it.
 * - **It is not bridged.** A bridged private chat is a Telegram or Slack chat
 *   projected in; its other end is a person somewhere else, and there is no
 *   session that is the same conversation. It keeps its row.
 *
 * An agent that opened the line itself (`relay_notify_user`) is this same shape
 * and follows the same rule, on purpose: the point is that the agent already has
 * a row, not that the operator started it.
 *
 * @param room - The room to judge.
 */
export function oneToOneDmAgentRef(room: RoomSummary): string | null {
  if (room.kind !== 'dm') return null;
  // Absent and `null` both mean "not bridged" — `GET /api/rooms` resolves this
  // field for every room it lists, and a fixture that omits it is describing an
  // ordinary room.
  if (room.bridge != null) return null;
  const roster = room.participants;
  if (roster == null || roster.length !== ONE_TO_ONE_ROSTER_SIZE) return null;
  const agents = roster.filter((author) => author.kind === 'agent');
  const people = roster.filter((author) => author.kind === 'human');
  if (agents.length !== 1 || people.length !== 1) return null;
  return agents[0]?.agentRef ?? null;
}

// === Membership ===

/**
 * An author's binding to one room. This is where per-room state lives: the read
 * cursor is keyed `(member, room)`, never per client and never per session, and
 * `responseMode` is this room's override of the agent's manifest default.
 */
export const RoomMemberSchema = z
  .object({
    roomId: z.string().min(1),
    authorId: z.string().min(1),
    responseMode: ResponseModeSchema.describe(
      'Per-room override, written explicitly at join time. Seeded from the manifest for a DM and "engaged" for a channel. A thread is a position inside a channel rather than a room of its own, so a reply there reads the channel\'s value — but the engaged window itself is thread-scoped, so being addressed in a thread does not engage the agent across the whole channel.'
    ),
    joinedAt: z.string(),
    joinedSeq: z
      .number()
      .int()
      .min(0)
      .describe(
        "The room's highest seq when this membership was written — 0 for somebody who joined an empty room. The floor under everything the member may be shown: joining a channel does not retroactively read what was said before you were in it. Distinct from `lastReadSeq`, which starts at 0 for everybody and moves as they read."
      ),
    lastReadSeq: z
      .number()
      .int()
      .min(0)
      .describe(
        'Where this member has read up to in this room. For a PERSON it is their own read state, shared with every other device they read on; for an AGENT it is what the room has shown it, which its next ambient turn reads from. One number either way — match yourself on `RoomWithRoster.viewerAuthorId` and this is your place in the room.'
      ),
  })
  .openapi('RoomMember');

export type RoomMember = z.infer<typeof RoomMemberSchema>;

/** A membership with its author resolved, which is what a roster renders. */
export const RoomRosterEntrySchema = RoomMemberSchema.extend({
  author: AuthorRefSchema,
  origin: AuthorOriginSchema.describe(
    'Where this member is: on this machine, or on the platform a bridged chat projects from. Derived from the stored author key, so it is a property of who they are and not of how this response was produced.'
  ),
}).openapi('RoomRosterEntry');

export type RoomRosterEntry = z.infer<typeof RoomRosterEntrySchema>;

/**
 * Somebody whose words are in a room's log but who is no longer on its roster
 * (DOR-2095). The same author-and-origin pair a roster entry carries, without a
 * membership to hang it on.
 */
export const RoomFormerAuthorSchema = z
  .object({
    author: AuthorRefSchema,
    origin: AuthorOriginSchema,
  })
  .openapi('RoomFormerAuthor');

export type RoomFormerAuthor = z.infer<typeof RoomFormerAuthorSchema>;

/**
 * One agent that is mid-turn in a room, read straight off the dispatcher's claim
 * map at the moment of the request.
 *
 * The same fact the room's `room_presence` signal carries, in the same grain —
 * the claim map is keyed `(room, agent)`, so one agent is one row here and never
 * two. It carries no cascade, no entry id and no session: those belong to the
 * live signal and to `GET /api/rooms/:id/sessions`, each of which was designed
 * with its own answer to who may read it.
 */
export const RoomWorkingClaimSchema = z
  .object({
    authorId: z.string().min(1).describe('The agent holding the claim, as a roster author id.'),
    since: z
      .string()
      .describe(
        'ISO 8601 — when its turn started, never when this response was built. It is what lets a freshly opened room draw "4m" rather than "0s" corrected a second later.'
      ),
  })
  .openapi('RoomWorkingClaim');

export type RoomWorkingClaim = z.infer<typeof RoomWorkingClaimSchema>;

/**
 * One room with its roster — the `GET /api/rooms/:id` body.
 *
 * `viewerAuthorId` is the answer to "which of these members am I", and it has
 * to be on the wire because nothing else tells a client. A reader used to be
 * findable by `kind === 'human'`, which was only ever true while an install
 * minted exactly one human author; with two, `find` returns whichever sorts
 * first and one person reads and advances the other's cursor. The server
 * already resolves this id on every one of these routes and already scopes the
 * read by it, so carrying it costs nothing and makes it authoritative rather
 * than inferred.
 */
export const RoomWithRosterSchema = RoomSchema.extend({
  members: z.array(RoomRosterEntrySchema),
  formerAuthors: z
    .array(RoomFormerAuthorSchema)
    .optional()
    .describe(
      'Everybody who wrote in this room and is no longer on its roster, oldest author first — so their messages keep their name and face instead of reading as "Unknown". An agent that was unregistered is here with `author.retired: true`; a person or agent who was only taken out of the room is here without it. Never the room\'s own system voice. Membership is live state and history is archive (DOR-2095): nothing on this list can be addressed or can answer. Optional so a caller that predates it still parses; absent means the same as empty.'
    ),
  viewerAuthorId: z
    .string()
    .min(1)
    .describe(
      'The author id the server resolved for THIS request — who the reader is. Match a roster member on it to find your own membership (your read cursor, your response mode); never match on `author.kind`. It is not necessarily on `members`: seeing a room and being in it are different things.'
    ),
  viewerIsOperator: z
    .boolean()
    .optional()
    .describe(
      'Whether THIS reader is the person who owns this install — the one gate that is not a membership. It rides the room read for the same reason `viewerAuthorId` does: the reader is already resolved here, and nothing else on the wire tells a client, so every operator-only affordance in a room had to be drawn for everybody and refused afterwards. **Absent means "this source cannot say", never `false`** — a caller that predates it still parses, and a screen reading it as a denial would hide the action from the one person who can take it. Used by the merge action on a room worktree diff (spec `canvas-agent-seat` §8); the server still refuses a non-operator, so this only decides what is drawn.'
    ),
  viewerCan: z
    .object({
      setUpFiles: z.boolean(),
    })
    .optional()
    .describe(
      'Actions THIS reader may take in this room. The server still enforces every action; this only keeps refused controls off the screen. Absent means this source cannot say.'
    ),
  reactionFrequents: z
    .array(z.string())
    .describe(
      "THIS reader's most-used reaction emoji, most-used first, always exactly three — the quick row in the message capsule. Counted across every room, because a person's reaction habits are theirs and not a room's, and padded from the shipped defaults so a new install still gets a full row. It rides the room rather than a route of its own for the same reason `viewerAuthorId` does: the reader is already resolved here, the value is one aggregate query, and a capsule that had to fetch it separately would draw an empty row first."
    ),
  deliverNotices: z
    .boolean()
    .optional()
    .describe(
      "Present only on a bridged room: whether a turn_failed or halted notice reaches the bridged chat (chats-as-channels spec §6.2, D-6 Q5). The one per-bridge override, seeded true for a DM and false for a channel. Absent on any room with no bridge — the field IS the tell that this room projects to an external chat, so the DorkOS app's bridge controls read their state from it."
    ),
  workingAgents: z
    .array(RoomWorkingClaimSchema)
    .optional()
    .describe(
      'Who is mid-turn in this room right now, one row per agent, oldest claim first. `[]` means nobody is, and the server always sends it — it is optional only so a caller that predates it still parses, and **absent means "this source cannot say", never "nobody"**. A live read of the dispatcher\'s claim map, so it is the same fact the `room_presence` signal carries; it rides the room read so a room opened mid-turn draws its working rows on the first paint instead of waiting up to 10s for the next republish. Named apart from `RoomSummary.working`, which answers the same question with a bare COUNT for a sidebar that draws a dot: the two shapes are routinely spread into one another, so one name for two types would be a silent mismatch rather than a caught one.'
    ),
}).openapi('RoomWithRoster');

export type RoomWithRoster = z.infer<typeof RoomWithRosterSchema>;

// === Moments ===

/**
 * What a moment marks — the milestone the room is pointing at.
 *
 * Every one of these is something that either happened or did not: an agent was
 * created, a pull request shipped, a week's work added up to a number. There is
 * no code here for "encouragement" or "tip", and there must never be one — a
 * moment a person cannot trace back to a real record is the thing this whole
 * feature is designed not to be (team-room-home spec D5.1).
 *
 * `agent_minted` is the one an AGENT noticed rather than a detector. It is not
 * a looser bar: it carries the same source, it rides the same guarded post path
 * as any other agent post, and it additionally has to name the agent that
 * minted it.
 *
 * `joined_room` marks an agent joining an ordinary channel (DOR-2106). It is the
 * only kind posted outside #team, and it is also the durable "this agent has
 * introduced itself here" marker: one per agent per room, ever.
 */
export const RoomMomentKindSchema = z
  .enum([
    'first_agent',
    'joined_team',
    'first_pr',
    'first_schedule',
    'first_overnight_run',
    'first_connection',
    'volume_mark',
    'anniversary',
    'agent_minted',
    'joined_room',
  ])
  .openapi('RoomMomentKind');

export type RoomMomentKind = z.infer<typeof RoomMomentKindSchema>;

/**
 * The kind of real record a moment was read from.
 *
 * Deliberately a closed list of the things this install actually keeps, so a
 * detector cannot invent a provenance: an agent's own record, a pull request,
 * a schedule, a session, a connection, or the activity log that already counts
 * what happened.
 */
export const RoomMomentSourceKindSchema = z
  .enum(['agent', 'pull_request', 'schedule', 'session', 'connection', 'activity'])
  .openapi('RoomMomentSourceKind');

export type RoomMomentSourceKind = z.infer<typeof RoomMomentSourceKindSchema>;

/**
 * What a moment was derived FROM — the record, and when it happened.
 *
 * Required, and required to name something: `ref` is the id or path of the one
 * record a reader could go and look at, and `observedAt` is when that record
 * says the thing occurred, never when the moment was written. A moment posted
 * an hour late is still about the hour it is about.
 */
export const RoomMomentSourceSchema = z
  .object({
    kind: RoomMomentSourceKindSchema,
    ref: z
      .string()
      .min(1)
      .describe(
        "The record's own identifier — an agent path, a session id, a pull request URL. Never a sentence, and never empty: a source that names nothing is not a source."
      ),
    observedAt: z
      .string()
      .min(1)
      .describe('When the thing actually happened, from the record. Not when this was posted.'),
  })
  .openapi('RoomMomentSource');

export type RoomMomentSource = z.infer<typeof RoomMomentSourceSchema>;

/**
 * A milestone worth marking, carried on the entry that says it.
 *
 * **A moment is a post, not a fourth kind of entry.** It rides
 * {@link RoomEntryBodySchema} beside the words a person reads, so every path
 * that already carries a post carries this one — the history page, the stream,
 * a bridge, a thread reply — and nothing had to learn a new entry kind. What
 * changes is how the feed DRAWS it (`MomentRow`).
 *
 * **`source` is what makes the type honest.** It is required, so the schema
 * itself refuses a moment nobody can trace; a detector with nothing to point at
 * has nothing to post.
 *
 * **`mintedByAgentRef` is required and nullable rather than optional**, so
 * every moment states who minted it and "nobody filled this in" can never be
 * read as "DorkOS did". `null` is DorkOS itself; an `agentAuthorRef` is the
 * agent that noticed, and an `agent_minted` moment must carry one.
 */
export const RoomMomentSchema = z
  .object({
    kind: RoomMomentKindSchema,
    source: RoomMomentSourceSchema,
    mintedByAgentRef: z
      .string()
      .min(1)
      .nullable()
      .describe(
        'The `agentAuthorRef` of the agent that minted this moment, or null when DorkOS itself did.'
      ),
  })
  .refine((moment) => moment.kind !== 'agent_minted' || moment.mintedByAgentRef !== null, {
    message: 'An agent-minted moment has to name the agent that minted it',
    path: ['mintedByAgentRef'],
  })
  .openapi('RoomMoment');

export type RoomMoment = z.infer<typeof RoomMomentSchema>;

// === Entries ===

/**
 * What an agent stopped to wait for, on an `awaiting_approval` notice.
 *
 * All three kinds write the SAME notice code — the room turn runner's damping
 * key depends on that, so splitting them into three codes would change
 * behaviour it relies on — and the entry therefore did not say which one it
 * was. This field has exactly one reader: a bridged chat renders its own
 * sentence per kind (spec `ask-entitlement` §5.4), because the room's own line
 * says "open its session" to somebody who may not have one.
 *
 * Optional on the body, so every entry stored before it existed still parses;
 * the bridge falls back to the approval sentence when it is absent.
 *
 * The names are the projector's own (`PendingInteractionDTO['type']`), so the
 * two cannot drift into meaning different things.
 */
export const RoomWaitingKindSchema = z
  .enum(['approval', 'question', 'elicitation'])
  .openapi('RoomWaitingKind');

/** What an agent stopped to wait for. */
export type RoomWaitingKind = z.infer<typeof RoomWaitingKindSchema>;

/**
 * Work an agent brought into a room's own repo, carried on the entry that
 * announces it (spec `project-rooms` §3.6).
 *
 * **A merge is an ordinary post, not a notice and not a moment.** A notice is a
 * refusal-shaped event and is damped — two merges a minute apart would collapse
 * into one line, which is exactly wrong for something that IS the content of a
 * project room. A moment is a milestone, and a room that marked every merge as
 * a milestone would have nothing left to call one. So a merge rides the body
 * beside `moment` and is drawn as what it is: a line in the log saying what
 * landed.
 *
 * It exists as structure rather than prose for one reader — the file explorer,
 * which follows the room's own stream and refreshes when it sees one of these
 * (§3.6). Everything a person reads is already in `text`.
 */
export const RoomMergeEventSchema = z
  .object({
    branch: z.string().min(1).describe("The agent's branch, `room/<worktree slug>`."),
    commit: z.string().min(1).describe('The merge commit on the room’s main branch.'),
    files: z.number().int().nonnegative().describe('How many files the merge touched.'),
    insertions: z.number().int().nonnegative().describe('Lines added.'),
    deletions: z.number().int().nonnegative().describe('Lines removed.'),
  })
  .openapi('RoomMergeEvent');

/** Work an agent merged into a room's repo. See {@link RoomMergeEventSchema}. */
export type RoomMergeEvent = z.infer<typeof RoomMergeEventSchema>;

/** The most paths one file-change entry lists; `pathCount` says how many there were. */
export const ROOM_FILE_CHANGE_MAX_PATHS = 20;

/**
 * A change a PERSON made to a room's files, carried on the entry that announces
 * it (spec `agent-home-desk` §7.2).
 *
 * The merge entry's shape and the merge entry's reasons: an ordinary post in the
 * room's own voice, addressed to nobody, triggering nothing — a person editing
 * `ROOM.md` is news for whoever reads the room next, not a reason for three
 * agents to start talking. `subjectAuthorId` on the body names the person.
 *
 * **Every path here is member-chosen text.** Render it as plain text, never as
 * markdown or a link; the entry's own `text` is composed on the server from
 * sanitized path segments.
 */
export const RoomFileChangeEventSchema = z
  .object({
    kind: z
      .enum(['edit', 'add', 'upload', 'rename', 'delete', 'from-attachment'])
      .describe('What the person did.'),
    paths: z
      .array(z.string())
      .max(ROOM_FILE_CHANGE_MAX_PATHS)
      .describe(
        'The files the change wrote or removed, in byte order — the first twenty. For a rename, the new paths.'
      ),
    pathCount: z.number().int().nonnegative().describe('How many files the change touched in all.'),
    from: z
      .string()
      .optional()
      .describe('For a rename, the file or folder as it was named before.'),
    target: z
      .string()
      .optional()
      .describe(
        'What the sentence names: the file edited or added; the folder an upload or a save from the chat went into (empty for the top folder); where a rename went; or the file or folder a delete removed. A folder ends in `/`. Absent on entries written before it existed.'
      ),
    commit: z.string().min(1).describe('The commit on the room’s main branch.'),
  })
  .openapi('RoomFileChangeEvent');

/** A change a person made to a room's files. See {@link RoomFileChangeEventSchema}. */
export type RoomFileChangeEvent = z.infer<typeof RoomFileChangeEventSchema>;

/**
 * What one turn put on, changed or took off a room's canvas, carried on the one
 * entry that announces it (spec `room-canvas` §6.2).
 *
 * **A merge-shaped body, not a notice.** Notice codes are refusal-shaped and
 * deliberately damped, and ADR `260829-115625` already worked out why per-change
 * content must not ride a damper: a damped per-change event is a change nobody
 * hears about. So this sits beside `moment` and `merge` on the body of an
 * ordinary post that the room writes in its own voice, addresses to nobody, and
 * triggers nothing from.
 *
 * **One of these per TURN, however many operations ran.** `ops` is the whole
 * turn's list, so a turn that opened three documents produces one line in the
 * log rather than three (etiquette E17). A turn that applied nothing writes no
 * entry at all.
 */
export const RoomCanvasChangeSchema = z
  .object({
    ops: z
      .array(
        z.object({
          change: z.enum(['opened', 'updated', 'closed']),
          documentId: z.string().min(1),
          type: z.string().min(1).describe('The canvas content type, e.g. `diff` or `browser`.'),
          title: z.string().describe('The document’s label. Another member’s words.'),
        })
      )
      .min(1),
  })
  .openapi('RoomCanvasChange');

/** What one turn did to a room's canvas. See {@link RoomCanvasChangeSchema}. */
export type RoomCanvasChange = z.infer<typeof RoomCanvasChangeSchema>;

// The document shape lives in its own leaf module so `session-stream.ts` can
// have it too without closing a cycle back through this file; re-exported here
// because every existing importer names `room-schemas` (spec
// `canvas-agent-seat` §1.3).
export { CanvasDocumentSchema, type CanvasDocument } from './canvas-schemas.js';
import { CanvasDocumentSchema } from './canvas-schemas.js';

/** Everything on one room's canvas (`GET /api/rooms/{id}/canvas`). */
export const CanvasDocumentListResponseSchema = z
  .object({ documents: z.array(CanvasDocumentSchema) })
  .openapi('CanvasDocumentListResponse');

/** A room's whole canvas. See {@link CanvasDocumentListResponseSchema}. */
export type CanvasDocumentListResponse = z.infer<typeof CanvasDocumentListResponseSchema>;

/**
 * Putting something on a room's canvas as yourself
 * (`POST /api/rooms/{id}/canvas`).
 *
 * The author is resolved from the request, never sent: an author a caller could
 * name is an author a caller could impersonate.
 */
export const OpenCanvasDocumentRequestSchema = z
  .object({
    content: UiCanvasContentSchema.describe('What to show. One of the fourteen canvas shapes.'),
    channel: CanvasChannelDeclarationSchema.optional(),
    pinned: z
      .boolean()
      .optional()
      .describe('Pin it, so it sorts first and is never dropped to make room.'),
  })
  .openapi('OpenCanvasDocumentRequest');

/** A request to put a document on a room's canvas. */
export type OpenCanvasDocumentRequest = z.infer<typeof OpenCanvasDocumentRequestSchema>;

/**
 * Changing one document on a room's canvas
 * (`PATCH /api/rooms/{id}/canvas/{documentId}`).
 *
 * Every field is optional and each does one thing, so a caller that only wants
 * to pin something does not have to re-send its content.
 */
export const UpdateCanvasDocumentRequestSchema = z
  .object({
    content: UiCanvasContentSchema.optional().describe('Replace what the document shows.'),
    pinned: z.boolean().optional().describe('Pin it, or unpin it.'),
    activate: z
      .boolean()
      .optional()
      .describe(
        'Move it to the front of the list. It changes the ORDER and nobody’s open tab — a shared canvas does not steal anyone’s view.'
      ),
  })
  .openapi('UpdateCanvasDocumentRequest');

/** A request to change a canvas document. */
export type UpdateCanvasDocumentRequest = z.infer<typeof UpdateCanvasDocumentRequestSchema>;

/**
 * Where a person looking at a room is, so somebody following them can be there
 * too (spec `canvas-agent-seat` §6).
 *
 * **Labels and coordinates, never content.** A document id the follower can
 * already see on the room's table, the page their browser is on, and how far
 * down they have scrolled. Nothing about what is IN the page travels, which is
 * what keeps a follow position safe to broadcast to a whole room.
 *
 * Declared HERE, beside the request that carries it, rather than down with the
 * signal frame that also does: the request schema below is built from it, and a
 * Zod schema read before its `const` is evaluated is a module-load error.
 */
export const RoomSignalViewSchema = z
  .object({
    /** The document on the room's table this person is looking at. */
    documentId: z.string().min(1),
    /** The page their browser is showing, when the document is a browser page. */
    url: z.string().optional(),
    /** How far down the document they have scrolled, in pixels. */
    scrollY: z.number().int().nonnegative().optional(),
  })
  .openapi('RoomSignalView');

/**
 * How often anything live in a room re-states itself on the room's stream.
 *
 * **One number, three producers, because it is one fact about the room's
 * ephemeral lane.** Signals never replay, so everything on that lane has to
 * restate itself or stop being true: an agent's work claim
 * (`RoomTriggerDispatcher`'s republisher), a follow claim (the follower's own
 * client) and a followed person's position (the leader's). Three copies of
 * 10 000 were three chances for two of them to drift apart, and the drift is
 * invisible — the indicator simply goes out a third of the time.
 *
 * Deliberately a constant and not configuration: it changes how quickly a stale
 * indicator heals, never what the room does. Tuning it would be a knob with no
 * honest guidance (room-presence spec §10).
 */
export const ROOM_LIVE_BEAT_MS = 10_000;

/**
 * How long anything live in a room stays true without being restated.
 *
 * Three beats, so two missed ones are survivable and three are not. Every TTL in
 * the ephemeral lane is this number — the presence indicator's, the follow
 * claim's on the server, and the follow position's in the browser.
 */
export const ROOM_LIVE_TTL_MS = ROOM_LIVE_BEAT_MS * 3;

/** Where a followed person is looking. See {@link RoomSignalViewSchema}. */
export type RoomSignalView = z.infer<typeof RoomSignalViewSchema>;

/**
 * Starting to follow somebody's browser in a room
 * (`PUT /api/rooms/{id}/follow`).
 *
 * The follower is resolved from the request, never sent — a follower a caller
 * could name is a follow a caller could put on somebody else.
 */
export const FollowRoomMemberRequestSchema = z
  .object({
    memberId: z
      .string()
      .min(1)
      .describe('The person to follow. People only — an agent has no view to share.'),
  })
  .openapi('FollowRoomMemberRequest');

/** A request to follow a room member. See {@link FollowRoomMemberRequestSchema}. */
export type FollowRoomMemberRequest = z.infer<typeof FollowRoomMemberRequestSchema>;

/**
 * Saying where you are looking, for whoever is following you
 * (`POST /api/rooms/{id}/follow/view`).
 *
 * Sent at most once every 250 ms, and only while the server has said somebody is
 * following. A position from somebody nobody follows is dropped.
 */
export const PublishRoomViewRequestSchema = RoomSignalViewSchema.openapi('PublishRoomViewRequest');

/** A request to share where you are looking. See {@link PublishRoomViewRequestSchema}. */
export type PublishRoomViewRequest = z.infer<typeof PublishRoomViewRequestSchema>;

/** Whether anybody was following, so the position was passed on. */
export const PublishRoomViewResponseSchema = z
  .object({
    followed: z
      .boolean()
      .describe(
        'True when somebody is following you and the position went out. False means stop sending.'
      ),
  })
  .openapi('PublishRoomViewResponse');

/** The answer to sharing a view. See {@link PublishRoomViewResponseSchema}. */
export type PublishRoomViewResponse = z.infer<typeof PublishRoomViewResponseSchema>;

/**
 * The thread a canvas document's discussion hangs off
 * (`POST /api/rooms/{id}/canvas/{documentId}/thread`).
 */
export const CanvasThreadResponseSchema = z
  .object({
    threadRootEntryId: z.string().min(1).describe('The entry heading the document’s discussion.'),
    created: z
      .boolean()
      .describe('True when this call started the thread; false when it was already there.'),
  })
  .openapi('CanvasThreadResponse');

/** A canvas document's discussion thread. See {@link CanvasThreadResponseSchema}. */
export type CanvasThreadResponse = z.infer<typeof CanvasThreadResponseSchema>;

/**
 * Saying you are editing a canvas document, or that you have stopped
 * (`POST /api/rooms/{id}/canvas/{documentId}/editing`).
 *
 * While you hold this, an agent's update to the same document is held rather
 * than applied, and the agent is told so. It lapses on its own when the
 * heartbeats stop.
 */
export const CanvasEditingRequestSchema = z
  .object({ editing: z.boolean() })
  .openapi('CanvasEditingRequest');

/** A request to take, refresh or release a canvas edit lock. */
export type CanvasEditingRequest = z.infer<typeof CanvasEditingRequestSchema>;

/** Who holds a canvas document's edit lock, and when it lapses. */
export const CanvasEditingResponseSchema = z
  .object({
    editingBy: z.string().nullable(),
    expiresAt: z.string().nullable(),
  })
  .openapi('CanvasEditingResponse');

/** The state of one document's edit lock. */
export type CanvasEditingResponse = z.infer<typeof CanvasEditingResponseSchema>;

/**
 * Saying which document on a room's canvas you are looking at, or that you are
 * looking at none (`POST /api/rooms/{id}/canvas/viewing`).
 *
 * The whole effect is one ephemeral `signal` frame telling the room's other
 * readers where your face goes. Nothing is written down, nothing is replayed,
 * and `null` is a real answer rather than a missing one: it is what a reader who
 * has left the canvas says on their way out.
 */
export const CanvasViewingRequestSchema = z
  .object({ documentId: z.string().min(1).nullable() })
  .openapi('CanvasViewingRequest');

/** A request to say where on a room's canvas somebody is looking. */
export type CanvasViewingRequest = z.infer<typeof CanvasViewingRequestSchema>;

/**
 * The most of a merge summary that survives to the commit subject and the room.
 *
 * **Shared so the cap is asked once.** The server sanitizes and truncates at
 * this length; a schema that accepted more would take a summary, silently cut
 * it, and post two thirds of somebody's sentence. Refusing at the door instead
 * means the caller finds out while it can still write a shorter one.
 */
export const MERGE_SUMMARY_MAX_CHARS = 200;

/**
 * Asking for one agent's work to be merged into a room's `main`
 * (`POST /api/rooms/:id/repo/merge`).
 *
 * **`worktree` is the operator's field and nobody else's.** An agent merging
 * through `merge_to_room_main` never sends one — it merges its own branch,
 * because publishing a colleague's unfinished work under your own summary is a
 * decision the room cannot unpick afterwards. The owner has no branch of their
 * own, so naming one is how they merge at all (spec §5 Q2), and a non-owner who
 * sends it is refused `OPERATOR_ONLY`.
 */
export const MergeRoomRepoRequestSchema = z
  .object({
    summary: z
      .string()
      .min(1)
      .max(MERGE_SUMMARY_MAX_CHARS)
      .describe(
        'What the work does, in one line. It becomes the merge commit’s subject and the sentence the room sees.'
      ),
    worktree: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Which working copy to merge, by the slug `room_repo_status` reports. Owner-only; omit it to merge your own.'
      ),
  })
  .openapi('MergeRoomRepoRequest');

/** A request to merge work into a room. See {@link MergeRoomRepoRequestSchema}. */
export type MergeRoomRepoRequest = z.infer<typeof MergeRoomRepoRequestSchema>;

/**
 * What kind of chat wrote a handed-off draft (DOR-4065). A helper inside a chat posts as that chat,
 * so it has no kind of its own.
 */
export const RoomSharedFromKindSchema = z.enum([
  'direct',
  'spin-off',
  'scheduled-task',
  'heartbeat',
  'room',
  'other',
]);

/** See {@link RoomSharedFromKindSchema}. */
export type RoomSharedFromKind = z.infer<typeof RoomSharedFromKindSchema>;

/**
 * Where a handed-off post came from (DOR-4065): the agent's own chat that wrote the draft. It holds
 * no title or room name, so the stored message names nobody's private chat; an agent reading the
 * post is told the rest only when the chat is its own.
 */
export const RoomSharedFromSchema = z
  .object({
    sessionId: z.string().min(1).describe('The chat that wrote the draft.'),
    kind: RoomSharedFromKindSchema,
    runtime: z.string().optional().describe('The runtime that chat runs on, when known.'),
    draftedAt: z.string().describe('When that chat handed the draft over (ISO 8601).'),
    replies: z
      .boolean()
      .describe('Whether a chat message reaches that chat, so a reply can be passed on to it.'),
  })
  .openapi('RoomSharedFrom');

/** See {@link RoomSharedFromSchema}. */
export type RoomSharedFrom = z.infer<typeof RoomSharedFromSchema>;

/**
 * The payload of a log entry.
 *
 * One shape rather than a union, because `kind` on the entry already says
 * whether this is someone talking or the room reporting: `notice` is set
 * exactly when `kind === 'notice'`, and `subjectAuthorId` names who the notice
 * is about when that is not the entry's own author (a refused trigger is
 * written by the system but is about the agent that did not reply).
 *
 * `moment` is the third field: set on a post that marks a milestone (spec
 * D5.1), never on a notice. `subjectAuthorId` does the same job for it as it
 * does for a notice — "tangerines joined your team" is written by the system
 * and is ABOUT tangerines, and that is the identity the feed draws.
 *
 * `answersEntryId` is about ORDER rather than identity: a room posts in arrival
 * order, so an answer is not always next to its question. It is set on every
 * agent-authored post a turn produces, because a reader cannot tell from the
 * outside which answers waited.
 *
 * `waitingKind` is the narrowest — see {@link RoomWaitingKindSchema}. It is set
 * only on an `awaiting_approval` notice, and has exactly one reader.
 *
 * `merge` follows `moment`'s pattern exactly: a post the
 * room writes in its own voice, ABOUT the agent named in `subjectAuthorId`, with
 * the machine-readable half beside the sentence a person reads.
 *
 * `canvas` is the newest and takes the SAME shape as `merge` for the same
 * reasons — one entry per turn, system-voiced, addressed to nobody, triggering
 * nothing. Optional like its two siblings, so every entry written before it
 * existed still parses.
 *
 * `fileChange` is the same shape again, for a change a PERSON made to the
 * room's files (spec `agent-home-desk` §7.2): one entry per commit, naming the
 * person in `subjectAuthorId`, waking nobody.
 */
export const RoomEntryBodySchema = z
  .object({
    text: z.string(),
    notice: RoomNoticeCodeSchema.optional(),
    /** Server-authored schedule report; the action always opens an app-owned run. */
    scheduleRun: z.object({ scheduleId: z.string(), runId: z.string() }).optional(),
    subjectAuthorId: z.string().optional(),
    moment: RoomMomentSchema.optional(),
    merge: RoomMergeEventSchema.optional(),
    canvas: RoomCanvasChangeSchema.optional(),
    fileChange: RoomFileChangeEventSchema.optional(),
    waitingKind: RoomWaitingKindSchema.optional(),
    turnCut: z
      .enum(['restart', 'stopped'])
      .optional()
      .describe(
        "Set on a `turn_failed` line for a turn that was cut before it finished, from the turn's saved record: `restart` when DorkOS restarted under it, `stopped` otherwise. Such a line points at no chat, since the chat holds nothing to see."
      ),
    handedOff: z
      .object({ sessionId: z.string() })
      .optional()
      .describe(
        "Set on a `halted` line when one agent is still working, in its own chat, on work this room handed off (DOR-5563). A room's Stop does not reach that work, so the line says it goes on and links the chat where it is stopped. The chat is the agent's own, not its room seat, so its id stays good."
      ),
    sharedFrom: RoomSharedFromSchema.optional().describe(
      "Set on a post an agent's room chat made from a draft another of that agent's chats handed it (DOR-4065). The app never shows it; agents read it in room history and their turn context. It names no chat: a chat id opens nothing without that chat's own access. Only the server writes it."
    ),
    greeting: z
      .enum(['first-run'])
      .optional()
      .describe(
        "Set on an agent's scripted greeting DorkOS wrote for it, such as DorkBot's first-run welcome in #team. It woke nobody, and it stays in the app: a chat bridge never delivers it."
      ),
    answersEntryId: z
      .string()
      .optional()
      .describe(
        'The entry this post answers, set on every agent-authored post the room writes for a turn. Chat posts in arrival order whatever a message is responding to, and an agent whose message waited behind work in another conversation answers out of order often rather than rarely — so the pointer is what a reader follows back to the question.'
      ),
    via: ForwardViaSchema.optional().describe(
      "Set on a person's comment a mini app forwarded into their Direct chat with an agent (DOR-3325): the app and the item it was typed on. The text is only what the person typed; this is shown as a muted line above it."
    ),
    todo: z
      .object({ todoId: z.string() })
      .optional()
      .describe(
        "Set on the to-do card DorkOS posts in its own voice into the person's Direct chat with the agent a to-do is assigned to (DOR-3088). Only the server writes it, and no request can carry it. The app draws the card from the to-do as the reader is allowed to see it, never from this entry's text."
      ),
  })
  .openapi('RoomEntryBody');

export type RoomEntryBody = z.infer<typeof RoomEntryBodySchema>;

// === Reactions ===

/**
 * The most code points one reaction emoji may carry.
 *
 * Sixteen, because the longest emoji anybody actually sends is a family ZWJ
 * sequence with skin tones — four faces, four modifiers, three joiners, eleven
 * code points — and a little headroom above it is cheaper than a cap somebody
 * hits. A subdivision flag is seven. It is a bound on the column, not a claim
 * about which sequences are real.
 */
export const REACTION_EMOJI_MAX_CODE_POINTS = 16;

/** Every code point a reaction may be built from: pictographs and their parts. */
const REACTION_EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component})+$/u;

/**
 * At least one code point that carries the picture. `Emoji_Component` alone
 * includes the plain digits and `#`, so without this `0123` would qualify.
 */
const REACTION_EMOJI_PICTURE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{20E3}]/u;

/**
 * Whether a string may be stored as a reaction: emoji, and nothing else.
 *
 * **The bar this clears is "not a text label".** A reaction row renders as a
 * pill next to a message, so a column that accepted free text would turn the
 * pill row into a second composer — and one nobody can delete a word from.
 * Everything here is about that: pictographs and the pieces emoji are assembled
 * from (joiners, variation selectors, skin-tone modifiers, regional indicators,
 * keycaps), a length bound, and nothing else. The letters a subdivision flag is
 * spelled with are allowed only inside one of the three real ones; anywhere else
 * they are not an emoji, so the value is refused.
 *
 * **It deliberately is NOT `\p{RGI_Emoji}`**, which would be the exact set an
 * emoji picker offers. That property needs the `v` regex flag, and the flag is a
 * `SyntaxError` — thrown while the module loads, taking every importer with it —
 * on any engine below Chrome 112 / Safari 17 / Firefox 116. This package loads in
 * the browser, and the client builds for Vite's baseline target, which is below
 * all three. A validator that can brick the app it validates for is not a better
 * validator.
 *
 * What it gives up in exchange is precision at the edges: `👍👍` passes, because
 * telling one grapheme cluster from two needs `Intl.Segmenter`, whose support
 * floor is the same problem. Be exact about how much that gives up — the cap is
 * sixteen CODE POINTS, and a plain emoji is one, so the widest thing that slips
 * through is a run of about sixteen of them. That is a silly pill on a row of
 * pills, not a text field: it cannot hold a word, a tag, or a sentence, which is
 * the whole property the column needs.
 *
 * @param value - The candidate reaction, exactly as it arrived.
 * @returns Whether it may be stored.
 */
export function isReactionEmoji(value: string): boolean {
  const codePoints = [...value];
  if (codePoints.length === 0 || codePoints.length > REACTION_EMOJI_MAX_CODE_POINTS) return false;
  if (stripStrayFlagLetters(value) !== value) return false;
  return REACTION_EMOJI_ONLY.test(value) && REACTION_EMOJI_PICTURE.test(value);
}

/** One emoji, validated. The wire type of every reaction field. */
export const ReactionEmojiSchema = z
  .string()
  .refine(isReactionEmoji, { message: 'A reaction has to be a single emoji' })
  .openapi('ReactionEmoji', {
    description:
      'One emoji, stored as the string that was sent — grapheme clusters, joiners, skin tones and flags all survive verbatim. There is no enum: an install that only ever accepted a fixed list would have to ship a migration to add a face.',
    example: '👍',
  });

/**
 * How many emoji the quick row in the message capsule holds.
 *
 * Three, from the approved design (`specs/room-messaging-design` §2): one hover
 * and one click to thank an agent. The server always returns exactly this many,
 * padding from {@link REACTION_FREQUENTS_DEFAULT}, so the row never reflows as a
 * person's history fills in.
 */
export const REACTION_FREQUENTS_COUNT = 3;

/**
 * The quick row before anybody has reacted to anything.
 *
 * Declared here rather than in the client so both sides cannot disagree about
 * what a new install's capsule offers. They are also the padding: somebody who
 * has only ever used 👀 gets `['👀', '👍', '❤️']`, never a row with two gaps in it.
 */
export const REACTION_FREQUENTS_DEFAULT: readonly string[] = ['👍', '❤️', '🎉'];

/**
 * Everyone who left one emoji on one entry.
 *
 * **Ids, not names**, exactly as {@link RoomEntrySchema.mentions} carries ids: a
 * reader already holds the roster, and a reaction from somebody who has since
 * left the room resolves to nothing on either shape — so carrying ids keeps one
 * resolution path instead of two and keeps the payload flat when fifty people
 * react to one message.
 *
 * `firstAt` is what orders the pill row. Ordering by it means a pill appears
 * where it appeared and stays there: sorting by count would make pills swap
 * places under the reader's cursor every time somebody else reacted.
 */
export const RoomEntryReactionSchema = z
  .object({
    emoji: ReactionEmojiSchema,
    authorIds: z
      .array(z.string().min(1))
      .describe(
        'Who reacted with this emoji, in the order they did — and, for two that landed inside the same millisecond, by author id, so two installs holding identical rows draw identical rows rather than leaving the order to whichever index the planner picked. Match against the room roster to render names; an id that is not on it belongs to somebody who has left.'
      ),
    firstAt: z
      .string()
      .describe(
        'When the first of these landed. The pill row is ordered by it, so a pill keeps its place as more people join it.'
      ),
  })
  .openapi('RoomEntryReaction');

export type RoomEntryReaction = z.infer<typeof RoomEntryReactionSchema>;

/** How the timeline may render an attachment inline, or `null` for a chip. */
export const RoomAttachmentPreviewSchema = z.enum(['image']).openapi('RoomAttachmentPreview');

/** One of {@link RoomAttachmentPreviewSchema}'s values. */
export type RoomAttachmentPreview = z.infer<typeof RoomAttachmentPreviewSchema>;

/** The longest original filename a room stores, in UTF-16 code units. */
export const ROOM_ATTACHMENT_NAME_MAX = 255;

/**
 * The most attachment ids one post may name.
 *
 * The SCHEMA's static ceiling, deliberately not the limit a person feels: it is
 * the maximum `config.uploads.maxFiles` may be set to
 * (`packages/shared/src/config-schema.ts` — `z.number().int().min(1).max(50).default(10)`).
 * The CONFIGURED value is enforced in the service, because config is read per
 * request and a Zod literal cannot be.
 */
export const ROOM_ATTACHMENT_MAX_PER_ENTRY = 50;

/**
 * One file posted with a room entry.
 *
 * Every field is SERVER-DERIVED. `name` is the uploaded filename after the same
 * sanitization `upload-handler.ts` applies, `size` is what actually landed on
 * disk, and `mimeType` is what the bytes were sniffed to be for an image and
 * what the client declared for everything else — which is why nothing is served
 * inline unless `preview` says the bytes themselves were checked.
 */
export const RoomAttachmentSchema = z
  .object({
    id: z.string().min(1).describe('ULID. Stable, unique within the room.'),
    name: z.string().min(1).max(ROOM_ATTACHMENT_NAME_MAX),
    mimeType: z.string().min(1),
    size: z.number().int().nonnegative(),
    preview: RoomAttachmentPreviewSchema.nullable().describe(
      'Non-null only when the BYTES were verified as that kind. A declared Content-Type never sets this.'
    ),
    url: z
      .string()
      .min(1)
      .describe(
        'Where to fetch it. Server-relative today; a remote store would answer an absolute https URL and no renderer changes.'
      ),
  })
  .openapi('RoomAttachment');

/** One file posted with a room entry, as it reaches a reader. */
export type RoomAttachment = z.infer<typeof RoomAttachmentSchema>;

/** What `POST /api/rooms/:id/attachments` answers with, in request order. */
export const RoomAttachmentUploadResponseSchema = z
  .object({ attachments: z.array(RoomAttachmentSchema) })
  .openapi('RoomAttachmentUploadResponse');

/** The body of a successful room attachment upload. */
export type RoomAttachmentUploadResponse = z.infer<typeof RoomAttachmentUploadResponseSchema>;

/**
 * One resolved `@mention`, located by where it sits in the entry's raw body.
 *
 * **The per-occurrence sibling of {@link RoomEntrySchema.mentions}**, and the
 * two answer different questions. `mentions` is the deduped set of author ids a
 * message reached — what addressing, dispatch and the cascade guard key on.
 * A span says *where* one `@handle` sits in {@link RoomEntryBody.text} so the
 * client can draw a pill exactly over it, without ever re-parsing the body (the
 * one thing "mentions resolve once, at write time" forbids). So there is one
 * span per written `@handle`, not one per author: `@ana @ana` yields two spans
 * and a single-id `mentions`.
 *
 * `offset` and `length` index the RAW body by UTF-16 code unit, the same units
 * a `string` is indexed and sliced by, so `body.text.slice(offset, offset +
 * length)` is exactly the matched `@handle`. When trailing sentence punctuation
 * was shaved to resolve the name (`@ana.` → `ana`), `length` covers only the
 * handle the resolver actually used (`@ana`), never the full stop.
 *
 * A span is emitted only for a handle that resolved to a LIVE author. A quoted
 * `@name` (blockquote, fenced or inline code) addresses nobody and gets none,
 * exactly as it contributes nothing to `mentions`; an unreachable ghost gets
 * none either, since there is no live pill to draw.
 */
export const MentionSpanSchema = z
  .object({
    offset: z
      .number()
      .int()
      .min(0)
      .describe('UTF-16 code-unit offset of the `@` in the raw body text.'),
    length: z
      .number()
      .int()
      .min(1)
      .describe('Length in UTF-16 code units of the matched `@handle`, `@` included.'),
    authorId: z.string().min(1).describe('The live author this occurrence resolved to.'),
    cc: z
      .boolean()
      .optional()
      .describe(
        'True when this mention only copies its author in: it came after `cc` on its line in a channel message, so no agent takes a turn for it (DOR-3453). Absent means the author was asked, which is how every older entry reads.'
      ),
  })
  .openapi('MentionSpan');

export type MentionSpan = z.infer<typeof MentionSpanSchema>;

/**
 * One durable item in a room's log.
 *
 * `seq` is per-room and monotonic — it is the cursor an unread divider, a
 * resume, and a paginated read all key on. The log is never trimmed: unlike the
 * session `EventLog` (capped at 5000, oldest evicted) a room that forgets what
 * was said is not a room.
 *
 * `cascadeRoot` / `cascadeDepth` carry the provenance the cascade guard reads
 * (ADR 260726-170127). A post by a human always starts fresh — its own id at
 * depth 0 — which is what lets a person re-engage a room the guard has stopped.
 */
export const RoomEntrySchema = z
  .object({
    roomId: z.string().min(1),
    seq: z.number().int().min(1),
    id: z.string().min(1).describe('Stable entry id (ULID). What a reaction would attach to.'),
    authorId: z.string().min(1),
    kind: RoomEntryKindSchema,
    body: RoomEntryBodySchema,
    mentions: z
      .array(z.string())
      .describe('Author ids resolved from @name at write time. Never re-parsed by the client.'),
    mentionSpans: z
      .array(MentionSpanSchema)
      .optional()
      .describe(
        "Where each resolved @mention sits in the raw body, so the client can draw a pill over it without re-parsing the text. One span per written @handle (not deduped like `mentions`), resolved once at write time. Optional for the same reason as `reactions`: the server's internal entry shape and entries that predate the field carry none, and absent should be read as empty — every wire path that carries a local room entry populates it."
      ),
    sessionId: z.string().nullable(),
    cascadeRoot: z.string().min(1),
    cascadeDepth: z.number().int().min(0),
    parentEntryId: z
      .string()
      .nullable()
      .describe(
        'The entry in this same room that this one answers, or null for a top-level entry. A thread is a relation between entries, never a room of its own (ADR 260728-022013).'
      ),
    threadRootEntryId: z
      .string()
      .nullable()
      .describe(
        "The entry at the head of this entry's thread, or null when it is top-level — including for a root that has replies, so a thread's reply count never counts its own root. The default timeline is every entry whose parentEntryId is null."
      ),
    signature: z.string().nullable().describe('Reserved for phase 4. Always null in v1.'),
    createdAt: z.string(),
    reactions: z
      .array(RoomEntryReactionSchema)
      .optional()
      .describe(
        "The entry's reactions right now, oldest pill first. Every path that delivers an entry to a reader carries it — the history page, the stream's hydration snapshot, a resume replay, and a live `entry` event, which carries `[]` because an entry a millisecond old has none. It is optional only because the server's internal entry shape exists before the roll-up runs; on the wire it is always present, and absent should be read as empty."
      ),
    attachments: z
      .array(RoomAttachmentSchema)
      .optional()
      .describe(
        "The files posted with this entry. Every path that delivers an entry to a reader carries it — the history page, the stream's hydration snapshot, a resume replay, and a live `entry` event. Optional only because the server's internal entry shape exists before the roll-up runs; on the wire it is always present, and absent should be read as empty."
      ),
    threadReplyCount: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'How many replies this entry\'s thread holds in the ROOM, which is not always how many the reader has. Unlike the two roll-ups above it, this is present on exactly one kind of entry: a thread root that came back in `threadRoots` because the page it belongs to does not contain it. That is the only case where the replies a client loaded are not the whole thread — a root INSIDE the page has every one of its replies in the page after it, so the loaded replies are the count, and a second number that could disagree with what is on screen would be worse than no number at all. Absent means "count what you have".'
      ),
  })
  .openapi('RoomEntry');

export type RoomEntry = z.infer<typeof RoomEntrySchema>;

// === Requests ===

export const CreateRoomRequestSchema = z
  .object({
    kind: z
      .enum(['channel', 'dm'])
      .describe(
        'A thread is not a room: it is a relation between entries, written by replying with POST /:id/threads (ADR 260728-022013).'
      ),
    title: z.string().min(1).max(200).optional(),
    slug: z.string().regex(ROOM_SLUG_REGEX).optional(),
    topic: z.string().max(500).optional(),
    members: z
      .array(z.string().min(1))
      .default([])
      .describe('Author ids to seed the roster with, besides the creator.'),
    agentPaths: z
      .array(z.string().min(1))
      .default([])
      .describe(
        'Agent directories to seed the roster with, minting an author row for any agent that has never been in a room. The DorkOS app knows agents by path and not by author id, so without this a DM takes two calls and a failed second one leaves a room with nobody in it. A DM may name any number of agents: one gives a one-to-one conversation, several give a group.'
      ),
    leadAgentPath: z
      .string()
      .min(1)
      .optional()
      .describe(
        "A channel's lead, as one of `agentPaths` (DOR-2823). Omitted, a channel's lead is the first agent in `agentPaths`. Refused with INVALID_LEAD on a direct message, or when it is not in `agentPaths`."
      ),
  })
  .refine((v) => v.title !== undefined || v.slug !== undefined, {
    message: 'A room needs a title or a slug',
    path: ['title'],
  })
  // A slug is a channel's `#name`; a DM has no slug, so a DM named only by one
  // used to render as the bare "#" its title fell back to.
  .refine((v) => v.kind !== 'dm' || v.title !== undefined, {
    message: 'A direct message needs a title',
    path: ['title'],
  })
  .openapi('CreateRoomRequest');

export type CreateRoomRequest = z.infer<typeof CreateRoomRequestSchema>;

/**
 * Open an agent's Direct chat (rule S12): its standing 1:1 with the person.
 * Name the agent, or a room that is the person's two-member DM with one agent.
 */
export const OpenDirectChatRequestSchema = z
  .union([
    z
      .object({
        agentPath: z.string().min(1).describe("The agent's directory, as Mesh registered it."),
      })
      .strict(),
    z
      .object({
        roomId: z
          .string()
          .min(1)
          .describe(
            'A direct message holding only the person and one agent. Any other room is refused with NOT_A_DIRECT_CHAT, because it opens as a room.'
          ),
      })
      .strict(),
  ])
  .openapi('OpenDirectChatRequest');

export type OpenDirectChatRequest = z.infer<typeof OpenDirectChatRequestSchema>;

/** Where an agent's Direct chat lives: the session the app opens, and the log under it. */
export const DirectChatSchema = z
  .object({
    sessionId: z
      .string()
      .describe('The session to open in the 1:1 view. Created the first time anything needs it.'),
    sessionIds: z
      .array(z.string())
      .describe(
        "Every id that session has held, current first. The room's entries keep the id their turn ran under, so this is how a reader tells which of them the session already shows."
      ),
    roomId: z
      .string()
      .describe(
        'The direct message underneath it, which holds the pings and older messages. Never shown as a room.'
      ),
    agentPath: z.string().describe("The agent's directory."),
  })
  .openapi('DirectChat');

export type DirectChat = z.infer<typeof DirectChatSchema>;

export const UpdateRoomRequestSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    topic: z.string().max(500).nullable().optional(),
    archived: z.boolean().optional(),
    leadAuthorId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "Set or clear a channel's lead (DOR-2823): an agent member's author id, or `null` for none. Refused with INVALID_LEAD on a direct message, or for an id that is not an agent member of this room."
      ),
    deliverNotices: z
      .boolean()
      .optional()
      .describe(
        "The one per-bridge override for outbound notices (chats-as-channels spec §6.2, D-6 Q5): whether a turn_failed or halted notice reaches this room's bridged chat. Valid only on a bridged room; a room with no bridge refuses this field with NOT_A_BRIDGED_ROOM."
      ),
    // Spend authority, and named separately in the refusal for it (DOR-1429;
    // the same posture `config-write-policy.ts` takes on the install-wide
    // twins). Every field on this schema is operator-only since DOR-608 —
    // `RoomService.updateRoom` refuses anyone but the person who owns the
    // install with `OPERATOR_ONLY` before a byte is written — and no room
    // capability tool exposes these four at all.
    ...roomLimitOverrideFields,
  })
  .openapi('UpdateRoomRequest');

export type UpdateRoomRequest = z.infer<typeof UpdateRoomRequestSchema>;

export const PostToRoomRequestSchema = z
  .object({
    text: z.string().min(1).max(100_000),
    sessionId: z
      .string()
      .min(1)
      .optional()
      .describe('The session that produced this post, when one did.'),
    attachmentIds: z
      .array(z.string().min(1))
      .max(ROOM_ATTACHMENT_MAX_PER_ENTRY)
      .optional()
      .describe(
        'Ids from POST /api/rooms/:id/attachments, in the order they should render. Yours, from this room, and not already posted.'
      ),
  })
  .openapi('PostToRoomRequest');

export type PostToRoomRequest = z.infer<typeof PostToRoomRequestSchema>;

export const AddRoomMemberRequestSchema = z
  .object({
    authorId: z.string().min(1).optional(),
    agentPath: z
      .string()
      .min(1)
      .optional()
      .describe('Add an agent by its directory, minting the author row if this is its first room.'),
    responseMode: ResponseModeSchema.optional().describe(
      'Omit to seed from the room kind: the agent manifest for a DM, "engaged" for a channel.'
    ),
  })
  .refine((v) => v.authorId !== undefined || v.agentPath !== undefined, {
    message: 'Provide authorId or agentPath',
    path: ['authorId'],
  })
  .openapi('AddRoomMemberRequest');

export type AddRoomMemberRequest = z.infer<typeof AddRoomMemberRequestSchema>;

export const UpdateMembershipRequestSchema = z
  .object({ responseMode: ResponseModeSchema })
  .openapi('UpdateMembershipRequest');

export type UpdateMembershipRequest = z.infer<typeof UpdateMembershipRequestSchema>;

/**
 * Move an agent's seat to another account (`POST /api/rooms/:id/members/:authorId/reseat`):
 * the account to move to, or none for the one with the most usage left.
 */
export const ReseatSeatRequestSchema = z
  .object({ account: z.string().min(1).optional() })
  .openapi('ReseatSeatRequest');

export type ReseatSeatRequest = z.infer<typeof ReseatSeatRequestSchema>;

/**
 * Where an agent's seat could move (`GET /api/rooms/:id/members/:authorId/reseat-options`):
 * the account it runs on now, and every Claude account it may move to, best
 * first. `eligible` says which can take it now; `reason` says why not. A
 * `signedOut` account can still be picked; its `reason` says it is signed out.
 * DorkOS credits are never listed. `seated` is false until the agent has
 * answered in this room, when there is nothing to move yet.
 */
export const ReseatOptionsSchema = z
  .object({
    current: z.object({ id: z.string(), label: z.string().nullable() }).nullable(),
    seated: z.boolean(),
    accounts: z.array(
      z.object({
        id: z.string(),
        label: z.string().nullable(),
        color: z.string(),
        eligible: z.boolean(),
        reason: z.string(),
        signedOut: z.literal(true).optional(),
      })
    ),
  })
  .openapi('ReseatOptions');

export type ReseatOptions = z.infer<typeof ReseatOptionsSchema>;

/**
 * Set (or clear) an author's handle.
 *
 * **`handle` is the raw string a person typed**, not a pre-validated one: the
 * server normalizes and judges it, so a client that skipped its own check
 * cannot store something the grammar forbids. An empty string clears the
 * handle, tombstoning whatever they had — that is the coercion the partial
 * unique index depends on, and it lives on the server for the same reason.
 */
export const SetAuthorHandleRequestSchema = z
  .object({
    handle: z
      .string()
      .max(64)
      .describe(
        'The new handle, without its `@`. Empty clears it. Refused with INVALID_HANDLE, HANDLE_TAKEN, HANDLE_RESERVED or HANDLE_LOOKALIKE.'
      ),
  })
  .openapi('SetAuthorHandleRequest');

export type SetAuthorHandleRequest = z.infer<typeof SetAuthorHandleRequestSchema>;

/**
 * Post a reply inside a thread.
 *
 * There is nothing to create first: a thread comes into existence when the first
 * reply points at a root entry, and this same request posts the second reply and
 * the twentieth (ADR 260728-022013). It carries `text` rather than a `title`
 * because what it writes is a message, not a room.
 */
export const PostThreadReplyRequestSchema = z
  .object({
    rootEntryId: z
      .string()
      .min(1)
      .describe(
        'The entry this reply hangs off, in this same room. Refused with NESTED_THREAD when it is itself a reply — one level deep is a service policy, not a shape the schema decided.'
      ),
    text: z.string().min(1).max(100_000),
    sessionId: z
      .string()
      .min(1)
      .optional()
      .describe('The session that produced this reply, when one did.'),
    attachmentIds: z
      .array(z.string().min(1))
      .max(ROOM_ATTACHMENT_MAX_PER_ENTRY)
      .optional()
      .describe(
        'Ids from POST /api/rooms/:id/attachments, in the order they should render. Yours, from this room, and not already posted.'
      ),
  })
  .openapi('PostThreadReplyRequest');

export type PostThreadReplyRequest = z.infer<typeof PostThreadReplyRequestSchema>;

/**
 * Toggle one emoji on one entry, or put it into a state you name.
 *
 * There is no `remove` verb and there is not going to be one: the pill IS the
 * toggle (`specs/room-messaging-design` §2, behaviour 1), so a second click on a
 * pill you already added takes it back. The server keys that on
 * `(entry, you, emoji)` rather than on anything the request says, which is what
 * holds at most one reaction there however many times anyone asks.
 *
 * `on` is the escape hatch from the one thing a toggle cannot survive, which is
 * a retry: send a flip twice and you have undone yourself. Naming the state you
 * want makes the call idempotent in effect, so a client that retries on a
 * timeout — or reconciles an optimistic pill against what the stream says — has
 * something safe to send. Omit it and the flip is what you get, which is the
 * right default for a click.
 */
export const ToggleReactionRequestSchema = z
  .object({
    emoji: ReactionEmojiSchema,
    on: z
      .boolean()
      .optional()
      .describe(
        'The state to land in: `true` puts the reaction there, `false` takes it away, and both are safe to send twice. Omit to flip whatever is there, which is what a click means. Sending `true` for a reaction you already have does NOT restamp it, so the pill keeps its place in a row ordered by first appearance.'
      ),
  })
  .openapi('ToggleReactionRequest');

export type ToggleReactionRequest = z.infer<typeof ToggleReactionRequestSchema>;

/**
 * What toggling a reaction answers with.
 *
 * 202 and identity-shaped, exactly like posting: the entry's new reaction set
 * reaches every reader — this one included — over `GET /api/rooms/{id}/events`,
 * so there is one delivery path rather than two. What the body adds is the two
 * things a reader cannot derive from its own click: which way the toggle went,
 * and what the quick row holds now that this reaction has been counted.
 */
export const ToggleReactionResponseSchema = z
  .object({
    accepted: z.literal(true),
    entryId: z.string().min(1),
    emoji: ReactionEmojiSchema,
    reacted: z
      .boolean()
      .describe(
        'The state your pill is in NOW: true when this call added the reaction, false when it took one back.'
      ),
    frequents: z
      .array(z.string())
      .describe(
        'Your quick row, recomputed with this reaction counted. Returned so the capsule stays current without a second request.'
      ),
  })
  .openapi('ToggleReactionResponse');

export type ToggleReactionResponse = z.infer<typeof ToggleReactionResponseSchema>;

export const ListRoomsQuerySchema = z
  .object({
    kind: RoomKindSchema.optional(),
    includeArchived: z.coerce.boolean().optional(),
  })
  .openapi('ListRoomsQuery');

export type ListRoomsQuery = z.infer<typeof ListRoomsQuerySchema>;

/** Page size `GET /api/rooms/:id/entries` uses when the caller names none. */
export const ROOM_ENTRY_PAGE_SIZE_DEFAULT = 50;

/** Largest page `GET /api/rooms/:id/entries` will serve. Beyond it, 400. */
export const ROOM_ENTRY_PAGE_SIZE_MAX = 200;

export const ListRoomEntriesQuerySchema = z
  .object({
    before: z.coerce.number().int().min(1).optional().describe('Return entries with seq < this.'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ROOM_ENTRY_PAGE_SIZE_MAX)
      .default(ROOM_ENTRY_PAGE_SIZE_DEFAULT),
  })
  .openapi('ListRoomEntriesQuery');

export type ListRoomEntriesQuery = z.infer<typeof ListRoomEntriesQuerySchema>;

// === Threads across rooms ===

/** How many threads `GET /api/rooms/threads` returns when the caller names none. */
export const THREAD_LIST_LIMIT_DEFAULT = 50;

/** Largest thread list that route will serve. Beyond it, 400. */
export const THREAD_LIST_LIMIT_MAX = 200;

/** Longest root excerpt a {@link ThreadSummary} carries. */
export const THREAD_PREVIEW_MAX_CHARS = 160;

export const ListThreadsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(THREAD_LIST_LIMIT_MAX)
      .default(THREAD_LIST_LIMIT_DEFAULT),
  })
  .openapi('ListThreadsQuery');

export type ListThreadsQuery = z.infer<typeof ListThreadsQuerySchema>;

/**
 * One thread the reader is in, as the sidebar's Threads section reads it
 * (spec `room-messaging-design` §3, cross-room surface 1).
 *
 * **Participation selects a thread; the room's roster permits it.** A thread is
 * here because the reader wrote its root or wrote one of its replies AND is on
 * that room's roster today — participation implies membership when the words
 * were written, never when they are read, so somebody removed from a room sees
 * none of its threads. There is no follow list and no stored membership — that
 * was assessed as real server lift and deferred until threads are noisy enough
 * to need the valve — so nothing about this shape is persisted anywhere; it is
 * derived from the room log on every read.
 *
 * The room is carried FLAT rather than nested, because that is every field a
 * row needs to name the room it belongs to and none of the ones it does not:
 * a thread row draws `#general`, never that channel's roster, topic, or
 * archived flag.
 */
export const ThreadSummarySchema = z
  .object({
    roomId: z.string().min(1),
    roomKind: RoomKindSchema,
    roomSlug: z.string().nullable().describe('Channels only, as on the room itself.'),
    roomTitle: z.string().min(1),
    rootEntryId: z.string().min(1).describe('The entry the thread hangs off.'),
    rootAuthorId: z.string().min(1),
    rootPreview: z
      .string()
      .describe(
        `The root's text, truncated to ${THREAD_PREVIEW_MAX_CHARS} characters. Empty when the root carried no text — a row draws a placeholder rather than pretending the message was blank.`
      ),
    replyCount: z.number().int().min(1).describe('Replies below the root. Never counts the root.'),
    unreadCount: z
      .number()
      .int()
      .min(0)
      .describe(
        "Replies above the reader's `(member, room)` read cursor. Opening the room clears this, exactly as it clears the room's own badge: there is one cursor per (member, room) and threads share it. A reply of the reader's OWN counts while it sits above that cursor — unread is measured against the cursor and nothing else, which is how `countUnread` measures the room's badge, and one rule measured in one place is worth more here than a special case for your own words. In practice the room you just wrote in is the room you have open, so the cursor passes it immediately."
      ),
    lastActivityAt: z.string().describe("The newest reply's timestamp. The list is sorted on it."),
  })
  .openapi('ThreadSummary');

export type ThreadSummary = z.infer<typeof ThreadSummarySchema>;

// === Responses ===

/**
 * One community that could not contribute to the room list — the wire form of
 * `CommunityWarning` (`community-adapter.ts` §8).
 *
 * **Restated here rather than imported, and the reason is a module cycle**: the
 * `CommunityAdapter` port imports this file for `RoomKindSchema`,
 * `AuthorKindSchema` and `RoomPresenceStateSchema`, so importing back would put
 * two top-level Zod modules in a cycle and leave whichever loaded second reading
 * an undefined schema. Nothing is duplicated by it: `community` is a branded
 * `CommunityRef` in the server's types and a plain string once it is JSON, which
 * is exactly the boundary this schema sits on, and a `CommunityWarning` passes
 * through unchanged.
 */
export const RoomListWarningSchema = z
  .object({
    community: z.string().min(1).describe('The community that degraded.'),
    label: z.string().min(1).describe('What a person calls that community.'),
    message: z
      .string()
      .min(1)
      .describe('Plain language, already safe to render — never a raw protocol string.'),
  })
  .openapi('RoomListWarning');

export type RoomListWarning = z.infer<typeof RoomListWarningSchema>;

/**
 * The `GET /api/rooms` envelope.
 *
 * `rooms` is this machine's own rooms and nothing else. `warnings` is the
 * per-community degradation every other configured community reports — empty on
 * an install that is only in this one, which is every install today.
 */
export const RoomListResponseSchema = z
  .object({
    rooms: z.array(RoomSummarySchema),
    warnings: z
      .array(RoomListWarningSchema)
      .describe(
        'Communities that could not contribute to this list, each already carrying the sentence to show. Empty is the normal case; a non-empty entry is never a reason to hide the rooms that did list.'
      ),
  })
  .openapi('RoomListResponse');

export type RoomListResponse = z.infer<typeof RoomListResponseSchema>;

/** The `GET /api/rooms/threads` envelope, most recent activity first. */
export const ThreadListResponseSchema = z
  .object({ threads: z.array(ThreadSummarySchema) })
  .openapi('ThreadListResponse');

export type ThreadListResponse = z.infer<typeof ThreadListResponseSchema>;

/**
 * The `GET /api/rooms/:id/entries` envelope, oldest-first within the page.
 *
 * **A page is self-describing** (DOR-690): a thread is a relation between
 * entries (ADR 260728-022013), so a reply is only drawable as a reply while the
 * entry heading its thread is loaded too — and a busy room pushes that root out
 * of the trailing page long before the replies stop arriving. `threadRoots`
 * carries exactly the roots this page points at and does not contain, so a
 * reader never has to ask a second time to know what it is looking at.
 *
 * The two arrays are separate rather than merged because they answer different
 * questions: `entries` is the PAGE — what `before` and `limit` selected, and
 * what a backwards cursor must be taken from — while `threadRoots` is context
 * from outside it, always older than the page's own oldest entry.
 */
export const RoomEntryListResponseSchema = z
  .object({
    entries: z.array(RoomEntrySchema),
    threadRoots: z
      .array(RoomEntrySchema)
      .describe(
        "The thread roots entries in this page reply to that the page itself does not hold, oldest first. Empty whenever every reply's root came back in the page. Never part of the page: each one sits below its oldest entry, so a `before=` cursor is read from `entries` alone. Each carries `threadReplyCount`, because a thread reaching back past the page is also the one case where what a reader loaded is not the whole of it."
      ),
  })
  .openapi('RoomEntryListResponse');

export type RoomEntryListResponse = z.infer<typeof RoomEntryListResponseSchema>;

/**
 * Why a message reached an agent and still bought no turn.
 *
 * Exactly the refusals the dispatcher makes **while the post is being written**,
 * which is the only set a 202 can honestly report.
 *
 * Nearly every one of them also writes the room's own notice, so this is the
 * faster path to the same truth rather than a second one. The exception is the
 * refusal the room deliberately stays quiet about: an agent posting with no turn
 * behind it is stamped at the depth ceiling, so everything it addresses is
 * refused — announcing that would spray a line per room-mate per post, with a
 * damping key that can never repeat. Telling the POSTER once, in the answer to
 * its own write, is what that agent needs and cannot spray.
 */
export const RoomTriggerSkipReasonSchema = z
  .enum(['depth', 'repeat', 'gone'])
  .openapi('RoomTriggerSkipReason');

/** Why a message reached an agent and still bought no turn. */
export type RoomTriggerSkipReason = z.infer<typeof RoomTriggerSkipReasonSchema>;

/** One agent a message reached that will not be answering it. */
export const SkippedTriggerSchema = z
  .object({
    authorId: z.string().min(1).describe('The agent that will not answer, as a roster author id.'),
    reason: RoomTriggerSkipReasonSchema.describe(
      'Which rule stopped it. `depth` — this back-and-forth has run as many automatic replies as the room allows. `repeat` — this agent has already taken its share of turns in this exchange. `gone` — its directory no longer holds the agent it was added as, so it can take no turn at all.'
    ),
  })
  .openapi('SkippedTrigger');

/** One agent a message reached that will not be answering it. */
export type SkippedTrigger = z.infer<typeof SkippedTriggerSchema>;

/**
 * What `POST /api/rooms/:id/entries` answers with.
 *
 * Identity, not delivery: the entry itself reaches every reader — including the
 * poster — over `GET /api/rooms/:id/events`, so the 202 carries only enough to
 * correlate an optimistic echo with the committed entry.
 *
 * `triggered` and `skipped` are the exception, and they are the same kind of
 * fact: **who this message asked, and who the room already knows will not
 * answer.** Target selection and the cascade guard both run synchronously inside
 * the write (`RoomTriggerDispatcher.dispatch`), so the answer exists by the time
 * the 202 is built, and a composer that has it can say "nobody picked this up
 * because the reply limit tripped" instead of leaving a person watching a room
 * that never moves. Both are additive and optional so an older client still
 * parses; the server always sends both, and **absent means "this source cannot
 * say", never "nobody".**
 *
 * **This is the accept-time answer, and it is not a promise that a turn ran.** A
 * message the room accepts is gathered into a batch, and the batch is judged
 * again when it closes — so an agent in `triggered` can still end up not
 * answering. Four ways, and they do not all announce themselves:
 *
 * - Its share of the exchange was spent by a reply that landed while the batch
 *   waited, the room ran out of automatic turns, or it left the room. Each of
 *   those is written into the room as a notice, so the reader finds out.
 * - **Or the room decided it had nothing to add.** An agent that is merely
 *   OVERHEARING — engaged in the room, not addressed by this message — can be
 *   routed to silence by the response gate, deliberately and with no notice at
 *   all, because a line every time an agent tactfully says nothing is the
 *   over-participation the gate exists to prevent.
 *
 * That last one never applies to a message that NAMED somebody or to a direct
 * message: those are addressed, and an addressed message runs its turn. So the
 * case a person is most likely to be watching for — "I asked Ana something" — is
 * the case where `triggered` is strongest.
 *
 * **The turn budget is therefore never in `skipped`.** A room's spend is charged
 * when the collect window closes, a scheduled macrotask after this response has
 * been sent, so a budget refusal has not happened yet and claiming one would be a
 * guess. Same for a turn merely waiting behind an agent's other work: it is in
 * `triggered`, because the room did ask for it.
 */
export const PostToRoomResponseSchema = z
  .object({
    accepted: z.literal(true),
    entryId: z.string().min(1),
    seq: z.number().int().min(1),
    triggered: z
      .array(AuthorRefSchema)
      .optional()
      .describe(
        'The agents the room ASKED to reply, in roster order — not a promise that any of them did. When the room gathers this message into a batch and that batch closes, it judges it again and can still stop one of these agents: a limit reached (which the room announces as a notice) or, for an agent that was merely overhearing rather than addressed, a decision that it had nothing to add (which is deliberately silent). Neither ever appears in this field. An agent this message NAMED, or the agent on the other side of a direct message, is not subject to the second one. `[]` means the message addressed nobody who could answer, which is the ordinary shape of a message nobody was meant to pick up. An agent already mid-turn is HERE rather than in `skipped`: the room asked it, and it answers when the work in front of it ends.'
      ),
    skipped: z
      .array(SkippedTriggerSchema)
      .optional()
      .describe(
        'The agents this message reached that will not be answering it, each with the rule that stopped it. `[]` is the ordinary case. Nearly every entry here also has a durable notice in the room, and this is the faster path to the same truth rather than a second one. The exception is the one refusal the room deliberately stays quiet about — an agent posting with no turn behind it is stamped at the depth ceiling, so everything it addresses is refused; announcing that in the room would spray a line per room-mate per post, but telling the POSTER, once, in the answer to its own write, is exactly what it needs to hear.'
      ),
  })
  .openapi('PostToRoomResponse');

export type PostToRoomResponse = z.infer<typeof PostToRoomResponseSchema>;

/**
 * What stopping a room did.
 *
 * `stopped: 0` is a real and useful answer rather than a failure: it says the
 * room was already idle, which is what pressing stop a second time means. The
 * room's own `halted` notice says the same thing to everybody in it.
 */
export const HaltRoomResponseSchema = z
  .object({
    stopped: z.number().int().min(0),
  })
  .openapi('HaltRoomResponse');

export type HaltRoomResponse = z.infer<typeof HaltRoomResponseSchema>;

/**
 * What asking to be answered first did.
 *
 * `promoted: false` is a real answer rather than a failure: it says there was
 * nothing waiting, which is what a button left over from a wait that has already
 * ended looks like. Nothing was reordered and nothing went wrong.
 */
export const PromoteHoldResponseSchema = z
  .object({
    promoted: z.boolean(),
  })
  .openapi('PromoteHoldResponse');

export type PromoteHoldResponse = z.infer<typeof PromoteHoldResponseSchema>;

/** Which session one agent's work in a room runs in. */
export const RoomSessionBindingSchema = z
  .object({
    /** The agent's author id in this room. */
    authorId: z.string().min(1),
    /** The session its turns run in. */
    sessionId: z.string().min(1),
  })
  .openapi('RoomSessionBinding');

export type RoomSessionBinding = z.infer<typeof RoomSessionBindingSchema>;

/**
 * What `GET /api/rooms/:id/sessions` answers with: ids, and nothing else.
 *
 * **The narrowness is the security claim.** This exists so the room's live lane
 * can offer "Open its session" — a link, which needs a session id and nothing
 * more. No session content, no working directory, no status: a route that
 * answered those would be a second, unreviewed way to read a session, reached
 * through a room.
 */
export const RoomSessionsResponseSchema = z
  .object({ bindings: z.array(RoomSessionBindingSchema) })
  .openapi('RoomSessionsResponse');

export type RoomSessionsResponse = z.infer<typeof RoomSessionsResponseSchema>;

// === SSE ===

/**
 * The hydration frame a cold `GET /api/rooms/:id/events` connect opens with.
 * `cursor` is the seq the live subscription resumes from, so a client that
 * reconnects with `Last-Event-ID` never re-reads what it already has.
 */
export const RoomSnapshotSchema = z
  .object({
    room: RoomWithRosterSchema,
    entries: z.array(RoomEntrySchema),
    cursor: z.number().int().min(0),
    /**
     * Every document on the room's canvas right now, so a cold connect hydrates
     * the whole table in one frame instead of waiting for the next change.
     *
     * Optional so a producer that predates the canvas — an older server, a test
     * harness — still validates; absent means the same thing an empty array
     * does, and a client treats it that way.
     */
    canvas: z.array(CanvasDocumentSchema).optional(),
  })
  .openapi('RoomSnapshot');

export type RoomSnapshot = z.infer<typeof RoomSnapshotSchema>;

/**
 * Where a working indicator is in its life: an agent has taken a turn, has
 * outrun the room's wait, is waiting to start one, or has finished.
 *
 * **`held` is the one member that describes work which has NOT started.** This
 * room's message is waiting behind a turn the same agent is running somewhere
 * else — one agent is one working directory, so the second turn cannot start
 * beside the first. It resolves into `working` when the other turn ends, or into
 * `done` when the wait is given up on.
 *
 * Declared once and reused by `community-adapter.ts`'s presence payload, so the
 * lifecycle a room publishes locally and the one a community carries outward can
 * never drift into two vocabularies. The two payloads DO differ on optionality —
 * `entryId` and `since` are required here and optional on the port — and that is
 * capability-honest rather than drift: this room is the producer and always knows
 * both, while a remote backend may be able to say only that somebody is working.
 *
 * **Adding a member is additive for a remote producer**, which is what keeps
 * that reuse honest: a backend that has no notion of holding simply never sends
 * `held`, and `communityConformance` requires nothing of it.
 */
export const RoomPresenceStateSchema = z
  .enum(['working', 'working_late', 'held', 'done'])
  .openapi('RoomPresenceState');

/** Where a working indicator is in its life. See {@link RoomPresenceStateSchema}. */
export type RoomPresenceState = z.infer<typeof RoomPresenceStateSchema>;

/**
 * What a `held` indicator is waiting behind.
 *
 * **Ids only, and that is the whole disclosure design.** A reader in this room
 * may not be a member of the room whose turn is in the way, so the wire carries
 * no title, no topic, no author and no message text — and a room id grants
 * nothing on its own, because "not a member" answers exactly as "no such room".
 * The client resolves the id against the rooms it can already see: a reader who
 * can see that room reads its name, and a reader who cannot reads "another
 * conversation".
 */
export const RoomHeldBehindSchema = z
  .object({
    roomId: z
      .string()
      .min(1)
      .describe(
        'The room whose turn is in the way. An id and nothing else: the reader resolves it against the rooms they can already see, and a reader who cannot see it reads "another conversation".'
      ),
    othersWaiting: z
      .boolean()
      .describe(
        'This agent is holding a message in at least one OTHER conversation too. A boolean, never a count or a list — it exists only to decide whether "Answer here first" would do anything.'
      ),
    severalInTheWay: z
      .boolean()
      .optional()
      .describe(
        "More than one of this agent's turns is running elsewhere, so whichever finishes first may be the one that lets this message start — `roomId` names only the one that has run longest. A boolean, never a count, for the same reason as `othersWaiting`. Absent from a producer that predates `rooms.maxConcurrentTurnsPerAgent`, and read as `false`."
      ),
  })
  .openapi('RoomHeldBehind');

/** What a `held` indicator is waiting behind. See {@link RoomHeldBehindSchema}. */
export type RoomHeldBehind = z.infer<typeof RoomHeldBehindSchema>;

/** A committed log entry arriving live. Carries `seq`, so it replays. */
export const RoomEntryEventSchema = z
  .object({
    type: z.literal('entry'),
    seq: z.number().int().min(1),
    entry: RoomEntrySchema,
  })
  .openapi('RoomEntryEvent');

/**
 * An ephemeral signal — typing, presence, a receipt. Delivered live and dropped
 * on replay, so it carries no `seq` and never enters the log. A room's record
 * is what another member should be able to read later; "Ana is typing" is not
 * that.
 */
export const RoomSignalEventSchema = z
  .object({
    type: z.literal('signal'),
    signal: SignalTypeSchema,
    authorId: z.string().min(1),
    at: z.string(),
    /** Where in the working lifecycle this author is, on a `'progress'` signal. */
    state: RoomPresenceStateSchema.optional(),
    /**
     * The entry whose trigger this presence is about. With `(room, authorId)` it
     * is the indicator's whole identity, which is what lets one agent be working
     * on two things at once without either release clearing the other.
     */
    entryId: z.string().optional(),
    /**
     * When the work started, ISO 8601 — never when this event was sent. Elapsed
     * time is derived from it, and it rides EVERY publish rather than only the
     * first: signals never replay, so an event has to be renderable on its own by
     * a client that connected after the work began.
     */
    since: z.string().optional(),
    /**
     * What this agent's turn is doing right now, when the room has heard a tool
     * call for it — the same structured reading `SessionStatus.activity`
     * carries, reused rather than restated.
     *
     * **Structure, never prose.** {@link SessionActivitySchema}'s own contract
     * is that the client owns the wording, so a reading minted by an older
     * server can never put stale copy on a newer screen, and one turn cannot be
     * described two ways by the session lane and the room lane.
     *
     * Optional on every publish, and absent far more often than the other three:
     * a turn before its first tool has none, a turn that has ended has had it
     * cleared, and a claim held for a turn that never started never had one. An
     * absent reading is not a gap to fill — the room's own sentence ("Kai is
     * working on it") is the honest thing to say instead.
     */
    activity: SessionActivitySchema.optional(),
    /**
     * What a `state: 'held'` indicator is waiting behind. Present on that state
     * and on no other, because nothing else is waiting on another room.
     */
    heldBehind: RoomHeldBehindSchema.optional(),
    /**
     * How a `state: 'done'` turn finished: it put something in front of the room,
     * or it ran and deliberately said nothing (spec `tool-only-room-replies` §D7).
     *
     * **An optional field, deliberately not a fifth {@link RoomPresenceStateSchema}
     * member.** That enum is parsed by every client and reused by the
     * `CommunityAdapter` presence payload, and `useRoomPresenceStore.observe`
     * DROPS a frame it cannot parse — so a new member would make an older client
     * fail to parse the release frame and leave the working pill spinning
     * forever. An optional field degrades to exactly today's behaviour on any
     * build that predates it.
     *
     * It exists because a working pill that appears and vanishes with nothing to
     * show reads as a crash, and a turn that decides nothing needs saying is now
     * an ordinary outcome rather than a rare one. It rides the ephemeral lane on
     * purpose:
     * the fact is past tense, so a reload forgetting it costs nothing, and
     * etiquette E16a is what makes a mechanical presence signal legal without it
     * counting as the agent participating.
     *
     * Absent on every other state, and absent on `done` from a producer that has
     * nothing to say about it.
     */
    outcome: z.enum(['answered', 'silent']).optional(),
    /**
     * Where this person is looking, on a `presence` signal about somebody
     * another member is following (spec `canvas-agent-seat` §6).
     *
     * **The payload is the discriminator**, exactly as {@link
     * RoomSignalEventSchema.shape.state} already discriminates an agent's work
     * claim from a bare presence: a `presence` frame with `view` is a follow
     * position, a `presence` frame with `state` is an agent working, and neither
     * reads the other's field. The check below refuses a frame carrying both,
     * so the two can never be confused by a reader that forgot to look.
     *
     * Published only while somebody is following, so a room where nobody
     * follows anybody carries none of these at all.
     */
    view: RoomSignalViewSchema.optional(),
    /**
     * Who this person has just started, or stopped, following.
     *
     * The claim itself, on the wire, because "publish only while somebody is
     * following" needs the person being followed to KNOW — and a room stream
     * everybody already reads is where they find out. An author id says the
     * follow began; `null` says it ended.
     *
     * **A second payload on the same signal rather than a second signal name.**
     * `specs/rooms/02-specification.md:229` forbids minting one, and this is
     * the same shape `view` is: a `presence` frame, discriminated by which
     * payload it carries, refused when it carries more than one.
     *
     * People only. An agent has no viewport to share and nothing to follow
     * with, so the server never mints one of these about an agent.
     */
    follows: z.string().min(1).nullable().optional(),
    /**
     * Which document on the room's canvas this author is looking at, on a
     * `'presence'` signal — the fact a small face on a tab is drawn from.
     *
     * **Absent is a real answer, not a gap.** On a `'presence'` signal it means
     * this author is looking at no document, which is what a reader says on the
     * way out of the canvas and what a turn says when its claim is released. So
     * a frame with it and a frame without it are the two halves of the same
     * statement, and neither is ever replayed: signals carry no `seq`, and a
     * face on a document somebody left ten minutes ago would be a worse answer
     * than no face at all.
     *
     * **An optional field rather than a seventh signal name**, for the reason
     * {@link RoomSignalEventSchema}'s `outcome` is one: the signal vocabulary is
     * shared with the relay and with `CommunityAdapter.publishSignal`, and a
     * client that cannot parse a new member drops the whole frame. `'presence'`
     * already exists in that vocabulary and nothing else in a room produces it.
     */
    documentId: z.string().optional(),
  })
  .check((ctx) => {
    const frame = ctx.value;
    // FOUR payloads, one per frame. `state` is an agent's work claim, `view` a
    // follow position, `follows` a claim opening or closing, `documentId` which
    // tab this author is on — a frame carrying two of them describes two
    // different things at once, and every reader downstream branches on exactly
    // one field.
    //
    // `documentId` is in this list for a reason a reader of the stream cares
    // about: absence of it is what tells the canvas slice that somebody LOOKED
    // AWAY. A follow frame carries no `documentId`, so one that also carried a
    // follow payload would be two statements at once, and the second of them
    // would take a face off a tab on every scroll.
    const carried = [
      frame.state !== undefined ? 'state' : null,
      frame.view !== undefined ? 'view' : null,
      frame.follows !== undefined ? 'follows' : null,
      frame.documentId !== undefined ? 'documentId' : null,
    ].filter((name): name is string => name !== null);
    if (carried.length > 1) {
      ctx.issues.push({
        code: 'custom',
        input: frame,
        message: `A presence signal carries one payload, not ${carried.join(' and ')}.`,
      });
    }
    // `presence` is the verb both follow payloads hang off. On any other signal
    // they would be a payload nothing knows how to read.
    for (const name of ['view', 'follows'] as const) {
      if (frame[name] !== undefined && frame.signal !== 'presence') {
        ctx.issues.push({
          code: 'custom',
          input: frame,
          path: [name],
          message: `\`${name}\` rides a presence signal, never a ${frame.signal} one.`,
        });
      }
    }
  })
  .openapi('RoomSignalEvent');

/**
 * One entry's reactions, after somebody changed them.
 *
 * ## Why this is a third event and not an entry update
 *
 * A reaction is DURABLE state — unlike a typing signal, which is gone the moment
 * nobody is looking — so a reader has to end up with the right pills after a
 * disconnect, not merely after a lucky one. Two shapes could carry that, and the
 * room's own stream decides between them:
 *
 * - **Version the entry and re-send it.** The stream has no such thing. A room
 *   entry is immutable, replay is `WHERE seq > cursor`, and `seq` is allocated
 *   once at insert — so a re-sent entry would either need a new `seq` (a second
 *   copy of the message in every reader's log) or keep its old one (below the
 *   cursor, therefore never replayed). Reactions on messages older than the
 *   cursor are the common case, so this shape is wrong exactly where it matters.
 * - **A reaction event carrying the entry's WHOLE current set.** That is this.
 *
 * ## What makes it correct across a gap
 *
 * Three properties, together:
 *
 * 1. **It is state, never a delta.** `reactions` is everything on the entry
 *    right now, so a reader that missed five of these and caught the sixth is
 *    correct again. A `reaction_added` / `reaction_removed` pair could not say
 *    that — one missed frame and the pills stay wrong until a reload.
 * 2. **It carries no `seq` and no `id:` line**, so it never moves the reader's
 *    `Last-Event-ID`. The cursor stays what it has always been: the highest
 *    durable ENTRY this reader holds. Giving reactions their own number would
 *    mean two cursors in one header, and a client that got the packing wrong
 *    would silently skip real messages.
 * 3. **A resume re-sends them for the window it can render, EVERY entry of it.**
 *    Replay covers entries above the cursor and each of those carries its own
 *    reactions; a reaction that changed on an OLDER message while the reader was
 *    away is covered by the handler emitting one of these per entry in the
 *    trailing window, after the replay — **including entries with no reactions
 *    at all**. Skipping the empties would look like a saving and would silently
 *    lose every REMOVAL: take a pill back while somebody is disconnected and the
 *    entry is unchanged, so nothing replays it, and it has no pills, so a resync
 *    that only named entries still holding some would say nothing about it and
 *    leave that reader showing a reaction the server no longer has. The empty
 *    event is the correction. Beyond the window a reader holds no entries to put
 *    pills on, and pages back through `GET /api/rooms/{id}/entries`, which
 *    carries reactions too.
 *
 * So the invariant is: **every path that hands a reader an entry hands over that
 * entry's reactions with it**, and this event keeps them fresh in between.
 */
export const RoomReactionEventSchema = z
  .object({
    type: z.literal('reaction'),
    entryId: z.string().min(1).describe('The entry in this room whose reactions changed.'),
    reactions: z
      .array(RoomEntryReactionSchema)
      .describe(
        "The entry's COMPLETE reaction set now, not a delta — an empty array means the last pill was taken back."
      ),
  })
  .openapi('RoomReactionEvent');

/**
 * The room's shared canvas changed — durable state, delivered live, replayed as
 * a whole set (spec `room-canvas` §2).
 *
 * **Modelled on {@link RoomReactionEventSchema}, not on an entry**, and it takes
 * that event's three properties for the same reasons:
 *
 * 1. **It is state, never a delta.** The frame carries the affected document's
 *    WHOLE current row, or its id and `closed: true`. A reader that missed five
 *    of these and caught the sixth is correct about that document again.
 * 2. **It carries no `seq` and no `id:` line**, so it never moves the reader's
 *    `Last-Event-ID`. The room stream has exactly one cursor — the highest
 *    durable ENTRY this reader holds — and giving canvas changes their own
 *    number would mean two numbers in one header, which a client that got the
 *    packing wrong would silently skip real messages over.
 * 3. **A resume re-sends the whole table**, one frame per live document, after
 *    the entry replay and the reaction resync. Because a close is a DELETION,
 *    that resync is authoritative as a SET: a client replaces its table from it
 *    rather than merging, which is what makes a close missed while disconnected
 *    self-correct.
 *
 * Ordering between two frames for one document is the row's own `rev`, which is
 * explicitly not a stream cursor.
 */
export const RoomCanvasEventSchema = z
  .object({
    type: z.literal('canvas'),
    /** The document this frame is about. */
    documentId: z.string().min(1),
    /** The document's WHOLE current state. Absent when `closed` — the row is gone. */
    document: CanvasDocumentSchema.optional(),
    /** True when the document was closed and every viewer should drop it. */
    closed: z.boolean().optional(),
    /** Which write produced it, for the unread dot and for tests. */
    change: z.enum(['opened', 'updated', 'activated', 'pinned']).optional(),
  })
  .openapi('RoomCanvasEvent');

/**
 * An entry the reader may already hold, as it stands now after it was changed
 * in place.
 *
 * Only a mirrored Community room ever sends one: a message there can be deleted,
 * removed or erased on the Community server after it was copied here, and the
 * redaction sync rewrites the copy (DOR-2336). A room on this machine never
 * edits an entry, so no other room produces this frame. `entry.body` is the
 * rewritten text — the tombstone — and never what it replaced.
 *
 * **Modelled on {@link RoomReactionEventSchema}, not on an `entry` frame**, for
 * the reason that event gives: re-sending an `entry` would need either a new
 * `seq` (a second copy of the message) or its old one (below every reader's
 * cursor, so the stream would drop it, and a frame id that walked the
 * reader's `Last-Event-ID` backwards). So:
 *
 * 1. **It is state, never a delta.** It carries the entry whole as the log now
 *    holds it; a reader that missed one and caught the next is correct again.
 * 2. **It carries no `seq` of its own and no `id:` line**, so it never moves
 *    the cursor. `entry.seq` only identifies the row a reader already holds.
 * 3. **A resume of a mirrored room re-sends the trailing window**, one frame per
 *    entry, after the replay — the correction for a change made while the
 *    reader was away, as the reaction resync is. Only that window (the server's
 *    `SNAPSHOT_HISTORY_LIMIT`, 100 entries): an older entry a reader already
 *    held and whose change it missed stays stale until it is read again.
 *
 * A reader replaces an entry it holds and ignores one it does not. History it
 * pages in later is read from the log, so it is normally rewritten already;
 * the exception is an older page whose read was answered just BEFORE the
 * rewrite and lands just after this frame, which then shows the old text until
 * the room is read again.
 */
export const RoomRevisionEventSchema = z
  .object({
    type: z.literal('revision'),
    entry: RoomEntrySchema.describe(
      'The entry as it stands now. Matches a held entry by `id`; replaces it in place.'
    ),
  })
  .openapi('RoomRevisionEvent');

/** Everything that travels on a room's SSE stream. */
export const RoomEventSchema = z
  .discriminatedUnion('type', [
    RoomEntryEventSchema,
    RoomSignalEventSchema,
    RoomReactionEventSchema,
    RoomCanvasEventSchema,
    ...CanvasChannelNotificationSchema.options,
    RoomRevisionEventSchema,
  ])
  .openapi('RoomEvent');

export type RoomEvent = z.infer<typeof RoomEventSchema>;
export type RoomEntryEvent = z.infer<typeof RoomEntryEventSchema>;
export type RoomSignalEvent = z.infer<typeof RoomSignalEventSchema>;
export type RoomReactionEvent = z.infer<typeof RoomReactionEventSchema>;
/** One change to a room's canvas, live. See {@link RoomCanvasEventSchema}. */
export type RoomCanvasEvent = z.infer<typeof RoomCanvasEventSchema>;
/** An entry changed in place, as it stands now. See {@link RoomRevisionEventSchema}. */
export type RoomRevisionEvent = z.infer<typeof RoomRevisionEventSchema>;

/**
 * The three required fields a `'progress'` signal carries on the rooms path,
 * plus the one that rides only a `held` state.
 *
 * Derived from the event rather than declared beside it, so the producer cannot
 * drift from the wire. They are optional on the event — a `'typing'` signal has
 * no lifecycle — and required HERE because of what a partial one costs
 * downstream: an indicator with no `entryId` cannot be keyed, and one with no
 * `since` cannot be aged or shown an elapsed time.
 *
 * **Required of the producer that always knows all three, not of every caller.**
 * `RoomTriggerDispatcher` owns the claim map, so its `publishPresence` dep takes
 * this whole type and is held to it. `RoomService.publishSignal` accepts a
 * `Partial` of it, because a `CommunityAdapter` caller's payload is optional
 * field by field (a remote backend may only be able to say that somebody is
 * working), and inventing an `entryId` to satisfy a required type would put a
 * fabricated key on the wire. The client is what makes that safe rather than
 * lossy: `useRoomPresenceStore.observe` DROPS any progress frame missing one of
 * the three, so an unkeyable indicator is never rendered and never has to be
 * cleared.
 *
 * `activity`, `heldBehind` and `outcome` are the three fields that stay OPTIONAL
 * for the producer, and that is capability-honest rather than a hole: the
 * dispatcher always knows which entry a claim answers and when it was taken,
 * genuinely does not know what a turn is doing before its first tool call, has
 * nothing to point at unless the indicator is `held`, and has nothing to say
 * about how a turn finished until it does.
 */
export type RoomPresencePayload = Required<Pick<RoomSignalEvent, 'state' | 'entryId' | 'since'>> &
  Pick<RoomSignalEvent, 'activity' | 'heldBehind' | 'outcome'>;

/**
 * The same presence, with the one field that names a person's work removed.
 *
 * The verb survives ("running a command", "reading a file"); the file name, the
 * command excerpt, the search pattern and the host do not. What is left is the
 * shape of the work rather than its content, which is the most any audience
 * beyond this operator's own cockpit is owed — the same rule the room's durable
 * waiting notice already follows.
 *
 * A function rather than a comment on each call site because there are two call
 * sites today, and the third one somebody adds is the one that would forget.
 *
 * Constrained on `object` with the field intersected in rather than on the field
 * itself: a constraint that is nothing BUT optional properties is a weak type,
 * so passing the ordinary payload — one that carries no reading — failed to
 * compile with an error about having "no properties in common", which is the
 * opposite of what this function is for.
 *
 * @param payload - The presence a producer is about to hand outward.
 * @returns The same payload with `activity.target` gone. A payload carrying no
 *   activity at all comes back untouched — never with an empty one invented for
 *   it.
 */
export function withoutActivityTarget<T extends object>(
  payload: T & { activity?: SessionActivity }
): T & { activity?: SessionActivity } {
  if (payload.activity === undefined) return payload;
  return { ...payload, activity: { toolName: payload.activity.toolName } };
}

// === Canonical serialization (reserved for signing) ===

/**
 * The subset of an entry a signature would cover. Deliberately excludes `seq`
 * (server-allocated), `mentions` (server-resolved) and the cascade columns
 * (server provenance): a signature attests to what the author wrote, not to
 * what the server decided about it.
 */
export interface SignableRoomEntry {
  roomId: string;
  id: string;
  authorId: string;
  kind: RoomEntryKind;
  body: RoomEntryBody;
  createdAt: string;
}

/** Code-unit ordering — deterministic everywhere, unlike `localeCompare`. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Recursively normalize a value: every string (key or value) to Unicode NFC,
 * every object's keys sorted by code unit, `undefined` properties dropped.
 */
function canonicalizeValue(value: unknown): unknown {
  if (typeof value === 'string') return value.normalize('NFC');
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value === null || typeof value !== 'object') return value;

  const normalized: Array<[string, unknown]> = [];
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    // `undefined` is dropped by JSON.stringify anyway; dropping it here keeps
    // the sorted key list and the emitted key list identical.
    if (raw === undefined) continue;
    normalized.push([key.normalize('NFC'), canonicalizeValue(raw)]);
  }
  normalized.sort((a, b) => compareCodeUnits(a[0], b[0]));
  return Object.fromEntries(normalized);
}

/**
 * Deterministic serialization of the signable subset of a room entry.
 *
 * Nothing signs in v1. This exists now so phase 4 can add a signature without a
 * migration and without re-deciding what "the same message" means: two installs
 * that disagree about key order or Unicode composition would produce different
 * bytes for identical content, and every signature would fail for a reason
 * nobody could see. Its output is pinned byte-for-byte by tests.
 *
 * The rules, in full: only the six {@link SignableRoomEntry} fields; object
 * keys sorted by UTF-16 code unit at every depth; every string NFC-normalized;
 * `undefined` properties dropped; no whitespace. Numbers use `JSON.stringify`'s
 * shortest round-trip form, so a non-finite number would serialize as `null` —
 * a body that needs one must carry it as a string.
 *
 * @param entry - The entry to serialize.
 * @returns The canonical UTF-8 JSON string.
 */
export function canonicalizeEntry(entry: SignableRoomEntry): string {
  return JSON.stringify(
    canonicalizeValue({
      authorId: entry.authorId,
      body: entry.body,
      createdAt: entry.createdAt,
      id: entry.id,
      kind: entry.kind,
      roomId: entry.roomId,
    })
  );
}
