/**
 * The contract between a room and whatever actually runs a turn.
 *
 * One port, two sides: `RoomTriggerDispatcher` asks, and `room-turn-runner.ts`
 * answers — and a test substitutes a script for the second without the first
 * noticing. Split out of `room-trigger.ts` because a port that lives inside its
 * caller reads as that caller's private business, and this one is neither: the
 * runner implements it, the room service passes it through, and every rooms
 * test in the suite stands one up.
 *
 * The vocabulary of an OUTCOME is deliberately here rather than in the
 * dispatcher: `late`, `unanswered` and "chose to stay quiet" are the things a
 * turn can do, and what the room SAYS about each is a separate decision that
 * belongs to `notices/notice-log.ts`.
 *
 * @module server/services/rooms/room-turn-port
 */
import type { TurnFailure } from './turn-guards/turn-waits.js';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type {
  DirectoryGrant,
  TurnPermissionCeiling,
  TurnStarter,
} from '@dorkos/shared/agent-runtime';
import type { RoomContextData, RoomContextFiles } from '@dorkos/shared/additional-context';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import type { SessionActivity } from '@dorkos/shared/session-stream';
import type { InterruptReceipt } from '@dorkos/shared/types';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { ProjectableAttachment } from './room-context.js';
import type { RoomTurnUnanswered } from './notices/notice-log.js';
import type { WaitingKind } from './notices/notice-copy.js';
import { PLATFORM_NAMED_ROOM } from './agent-facing-room-name.js';

/**
 * The runner's refusal when a room's session is bound to a runtime this server
 * is not running (DOR-1720).
 *
 * **A room keeps one session per `(room, agent)` and a session never changes
 * hands** (ADR-0255, DOR-764), so a runtime switched off after the conversation
 * started refuses every turn from then on. That is correct — the alternative is
 * resuming somebody's conversation on a program holding none of it — but until
 * this error existed it arrived at the dispatcher as a bare `Error`, was read as
 * "the turn failed", and left the room apologising once per message with no way
 * out of it stated anywhere. Carrying the runtime is what lets the room name the
 * program and both recoveries.
 *
 * **Thrown, not returned.** A refused turn must rewind the claim cursor — no
 * model saw the backlog, so those messages are still owed to whichever turn runs
 * next — and `unanswered` on a returned result deliberately keeps the advance.
 *
 * **A rooms-domain error rather than the registry's own
 * `RuntimeNotRegisteredError`**, which the session routes raise for the same
 * state and answer 503 for. The two speak the same language to a reader by
 * design; they are separate types because more than twenty test files replace
 * the whole runtime-registry module with a double, and a room's ability to tell
 * this refusal from a crash must not depend on whether one of them re-exported a
 * class. The registry is asked a data question (`has`) and the rooms domain
 * raises its own refusal.
 */
export class RoomTurnRuntimeGoneError extends Error {
  /**
   * Build the refusal, naming what it was refused on.
   *
   * @param runtime - The runtime type the session is bound to.
   * @param sessionId - The bound session, or `null` if there was none to read.
   */
  constructor(
    readonly runtime: string,
    readonly sessionId: string | null
  ) {
    super(
      `Session '${sessionId ?? 'unbound'}' is bound to runtime '${runtime}', which is not registered on this server.`
    );
    this.name = 'RoomTurnRuntimeGoneError';
  }
}

/**
 * The room as its conventions block names it. The block's label is the room's title, and a
 * bridged group nobody renamed is titled by a stranger's choice, so it rides under the name the
 * turn's own context already uses (`agentFacingRoomName`, DOR-4453).
 *
 * @param request - The turn.
 */
export function conventionsRoomOf(request: Pick<RoomTurnRequest, 'room' | 'roomContext'>): Room {
  return request.roomContext.room.name === PLATFORM_NAMED_ROOM
    ? { ...request.room, title: PLATFORM_NAMED_ROOM }
    : request.room;
}

/** One agent turn, as the room asks for it. */
export interface RoomTurnRequest {
  /** The room the answer will be posted into. */
  room: Room;
  /** The agent author being triggered. */
  authorId: string;
  /**
   * The agent's home — who the turn is for, and where it stands.
   *
   * It selects the runtime, keys the claim map and both busy ceilings, names the
   * agent's copy of the room's files, and is the turn's working directory
   * (spec `agent-home-desk` §5.1, invariant I4).
   */
  agentPath: string;
  /**
   * The directory this turn runs in: always {@link RoomTurnRequest.agentPath}
   * for a room turn. Kept as its own field because it is where attachments are
   * projected (§5.4) and what the projector is keyed with, and because the desk
   * guard checks it before the runtime is called.
   */
  cwd: string;
  /**
   * The folders this turn may reach beyond its home, exactly as placement
   * computed them: the agent's copy of the room's files, the room's shared tree
   * read-only, and the parts of its git storage a commit writes. Empty for a room
   * with no files.
   */
  additionalDirectories: readonly DirectoryGrant[];
  /** The agent's copy of the room's files, or `null` when the room has none. */
  worktree: string | null;
  /**
   * Work to do when the turn LAUNCHES rather than when it is placed — see
   * `DispatchMessageOpts.prepareLaunch`. Supplied by the dispatcher, which holds
   * the room's session bindings and its worktree manager. It answers the files
   * section as the turn launches — after the turn-start refresh (spec
   * `agent-home-desk` §6.1) — and the runner puts it into the turn's room
   * context before the runtime renders it.
   */
  prepareLaunch?: (sessionId: string) => Promise<{ files?: RoomContextFiles }>;
  /** The session bound to this `(room, agent)`, or `null` on its first answer. */
  sessionId: string | null;
  /**
   * The account a seat just moved to (re-seat) starts on: a launch hint, which
   * the runtime honours only for a session with no transcript yet, so the
   * agent's "Runs on" is never changed. Set once, on the moved seat's first turn.
   */
  accountHint?: string;
  /** What a moved seat's first turn is told about the session it replaces. */
  seedContext?: string;
  /** The entry that triggered this turn. */
  entry: RoomEntry;
  /**
   * Whether the entry that triggered this turn was written by somebody OUTSIDE
   * this machine — a person in a bridged Telegram or Slack chat.
   *
   * **A trust boundary, not a label** (`AuthorOrigin` in `room-schemas.ts`: "the
   * difference between 'a person on this machine wrote this' and 'a stranger on
   * the internet wrote this'"). It exists for one decision, and the decision is
   * the runner's: a room turn follows the operator's configured power level
   * (DOR-1917), and a stranger's message must not be what starts a session at
   * it. Bridged rooms are projections of a relay binding, and a binding carries
   * its own grant precisely because nobody picked a mode for messages arriving
   * from off this machine (DOR-604). Without this flag the bridged path would be
   * strictly looser than the binding beside it, for the same sender.
   *
   * Derived from the author's STORED natural key through `authorOrigin()`, the
   * one derivation there is, so it is a property of who wrote the entry and not
   * of what else was happening when the turn ran. An author the registry cannot
   * find reads as external: losing the operator's power level costs a prompt,
   * while reporting a stranger as local would lose the boundary.
   */
  externalAuthor: boolean;
  /** Display-only provenance of the answered messages; never a permission input. */
  turnStarter?: TurnStarter;
  /**
   * What bounds this turn beyond the conversation's own level, as
   * `ceilingForEntries` (`limits/turn-ceiling.ts`) computes it. A turn runs at
   * its agent's set level whoever wrote what it answers (DOR-3440), so only two
   * things set one:
   *
   * - a post held to the runtime's default for who was calling (a network
   *   sign-in, DOR-3037): `'runtime-default'`;
   * - a teammate's post in a shared space: a record of their chain for the
   *   space's monthly limit, which lowers nothing.
   *
   * Another agent's post sets none, its level known or not (DOR-4693): what it
   * read reaches the turn as a mark ({@link RoomTurnRequest.carriedOutsider})
   * only when the post kept one. Never written to the conversation's stored
   * settings.
   */
  permissionCeiling?: TurnPermissionCeiling;
  /**
   * Whether a message this turn answers was written by anyone but a person on this machine
   * (`answersUntrustedText`): the runtime neither runs it as a command nor expands a file
   * reference in it. Not about level.
   */
  untrustedText?: true;
  /**
   * Set when a message this turn answers was written by someone who is neither the owner nor one of
   * our agents (`answersSomeoneElse`). Sent as `MessageOpts.wordsFrom`.
   */
  wordsFrom?: 'outside';
  /**
   * Whether a message this turn answers came from outside the team (`answersOutsideWords`): a
   * stranger on a bridged chat, a mini app's post, or a comment a mini app forwarded. The runner
   * notes it for the chat (`outside-words.ts`), which a narrowing of another agent's access, a
   * memory note and the shared browser read (DOR-4023). Another agent's post is not outside
   * words: the gate refuses it by who woke the turn instead.
   */
  outsideWords?: true;
  /**
   * Set when a message this turn answers is a TEAMMATE's: a space member who is
   * not this install's owner (DOR-2955, `limits/space-teammates.ts`). A record for
   * the space's monthly limit; it lowers nothing (`limits/teammate-turn.ts`).
   */
  teammate?: true;
  /**
   * Set when this turn answers a non-owner person while DOR-3858 is on, or carries an outsider mark
   * from earlier work (a hand-off or spin-off report, `handoff/seat-carry.ts`, DOR-3561). Sent as
   * `MessageOpts.carriedMarks`: the turn is refused a raise and keeps its level.
   */
  carriedOutsider?: true;
  /**
   * Who started the chain this turn belongs to, from every message it answers or was shown
   * (`limits/chain-origin.ts`, DOR-5645). Only the Linear allowance reads it; absent reads as
   * `unknown`, which asks.
   */
  chainOrigin?: ChainOrigin;
  /**
   * The same, as the posts' own rows say (`limits/post-origins.ts`), joined with what an aside
   * carries from the chat it came from. The runner notes it for the chat's saved record; absent
   * reads as `unknown`.
   */
  savedOrigin?: ChainOrigin;
  /**
   * Set when every outside word the turn answers or was shown is this room's own, with no post
   * carrying a mark from elsewhere and no moved seat (`limits/context-entries.ts`). The runner
   * notes it for the level seam, which alone decides what it explains (spec `fewer-asks` §8.2.1).
   */
  ownRoomWords?: true;
  /**
   * What the saved records of the chats whose words this turn holds named, for the seat's own
   * record (`core/turn-power/mark-record/ever-outside.ts`). It marks and bounds nothing.
   */
  everOutside?: readonly ReadMarkSource[];
  /**
   * The words the turn is triggered with — what reaches the model as the visible
   * user message, byte for byte.
   *
   * For an ordinary trigger this is `entry.body.text`, and stating it explicitly
   * rather than letting the runner reach for the entry is what lets ONE other
   * caller exist: the welcome-back offer (`RoomTriggerDispatcher.askAside`,
   * DOR-1046) asks an agent a question the room never posted, about an entry it
   * already did. The entry stays the thing the turn is ABOUT — it frames the
   * context and names the presence indicator — while this is the thing asked.
   *
   * It is still the whole message and nothing else: where the turn is happening
   * rides `roomContext` (ADR-0273), never this string.
   */
  prompt: string;
  /**
   * Where the turn is happening: the room, the roster, what the agent missed and
   * what is left to spend. Rides the runtime-neutral `additionalContext` bag
   * rather than the message (ADR-0273), so `entry.body.text` reaches the model
   * as exactly the words a person typed.
   */
  roomContext: RoomContextData;
  /**
   * The files {@link RoomTurnRequest.roomContext} refers to, and the runner's
   * obligation: every one of these must be on disk under {@link RoomTurnRequest.cwd}
   * before the turn starts, or the context is describing files the agent cannot
   * open.
   *
   * Carried on the request rather than looked up by the runner because the set
   * is decided by the context window `buildRoomContext` resolved — recomputing
   * it would make the two agree by convention instead of by construction
   * (ADR 260807-233816).
   */
  attachmentProjection: readonly ProjectableAttachment[];
  /**
   * Say that this turn has STOPPED and is waiting for a person — a tool
   * approval, a question, an MCP prompt.
   *
   * The one part of a turn a room has to hear about before the turn ends,
   * because the whole point of hearing it is that the turn will not end until
   * somebody acts. Everything else the runner reports is an outcome; this is a
   * state, reported while it is still true.
   *
   * Called once per prompt. The dispatcher damps repeats, so a runner never has
   * to remember whether it has already said this.
   *
   * @param waiting - What the turn stopped for.
   */
  onWaiting(waiting: RoomTurnWaiting): void;
  /**
   * Say what this turn is doing right now — the tool it just started, or `null`
   * when it is no longer doing anything nameable.
   *
   * The sibling of {@link RoomTurnRequest.onWaiting}, and reported for the same
   * reason: it is a STATE while it is still true, not an outcome. Everything
   * else the runner reports is settled by the time the room hears it.
   *
   * Called on every tool call inside this turn, and once with `null` at the
   * turn's end, however it ends. The dispatcher decides how often any of that
   * reaches the wire — a runner never has to remember what it last said.
   *
   * @param activity - The tool the turn just started, or `null` to clear.
   */
  onActivity(activity: SessionActivity | null): void;
  /**
   * Say which session this turn is actually running on, once the runtime has
   * named it.
   *
   * The room binds a `(room, agent)` session BEFORE the claim, but on a first
   * turn the id it binds is a PLACEHOLDER — the runtime names the session
   * itself, mid-turn. So a mid-turn tool post that read the binding would stamp
   * an id nothing ever writes to again (spec `tool-only-room-replies` §D8).
   *
   * Called once, as soon as the turn's canonical id is known and before the
   * answer is collected, so almost every tool call inside the turn sees the real
   * one. A runner that never calls it leaves the claim without a session id, and
   * a tool post then carries none rather than carrying a wrong one.
   *
   * @param sessionId - The canonical session this turn is running on.
   * @param continued - Where the turn's work came from, when it went on in a new chat: the room
   *   moves the seat there now, so what that chat starts mid-turn reports to it (DOR-5677).
   */
  onSessionBound(sessionId: string, continued?: RoomTurnResult['continued']): void;
  /**
   * The run this turn is, when the run record already holds it: a trigger's
   * waiting run, let go by the turn port (T10b). Absent, the runner mints one.
   */
  runId?: string;
  /**
   * How the turn is handed over when the turn port is the one letting it go
   * (T10b): the waiting run's `start_turn` asked the room to build it, and takes
   * the words back through this. Absent, the runner hands the turn over itself.
   */
  handOver?: RoomTurnHandOver;
}

/** Hands a built room turn over and answers as the space face's `handOverTurn` does. */
export type RoomTurnHandOver = (
  input: StartTurnInput,
  opts: { runId: string }
) => Promise<HandOverNowAnswer>;

/** One reason a turn has stopped and can make no progress without a person. */
export interface RoomTurnWaiting {
  /**
   * What sort of answer the turn is parked on; picks the room's words. `slot`
   * is the one that is not a person: every agent on this computer is busy, and
   * the turn starts when one finishes (DOR-3012).
   */
  kind: WaitingKind | 'slot';
  /**
   * The tool an approval is about, when the prompt names one. **For the log
   * only** — see `buildWaitingNotice` on why it is not in the room's copy.
   */
  toolName?: string;
  /**
   * The room an approval card is shown in, when the wait is on one (DOR-4610).
   * The room shows its own cards at the live end, so its line points there.
   */
  cardRoomId?: string;
}

/** What a turn produced, however long it took to produce it. */
export interface RoomTurnReply {
  /**
   * What the turn wrote back to its OWN session, or `null` when it wrote
   * nothing.
   *
   * **The room never posts it, and since DOR-2099 there is no mode in which it
   * would.** A turn speaks by calling `post_to_room`, by reacting, or not at
   * all; this is the agent's thinking, which belongs to whoever is reading that
   * session. It is carried because two things still want it — the halted-turn
   * log line, which records whether there was anything to drop, and a runner
   * that hands a turn's words back to a caller that asked for them.
   */
  text: string | null;
  /** Set when the room got no answer for a reason a member should see. */
  unanswered?: RoomTurnUnanswered;
  /**
   * Why a `failed` turn failed: the runtime's refusal when it never started
   * (so the room's notice can name it), and a detail for the log either way
   * (DOR-3012).
   */
  failure?: TurnFailure;
}

/** An answer that arrived after the room stopped waiting for it. */
export interface LateRoomReply extends RoomTurnReply {
  /** How long the answer took, from the trigger to the turn closing. */
  waitedMs: number;
}

/** What one agent turn produced. */
export interface RoomTurnResult extends RoomTurnReply {
  /**
   * The session the turn ran on. Bound to `(room, agent)` first-write-wins, so
   * an agent keeps one thread of context per room.
   */
  sessionId: string;
  /**
   * Set when the turn outran the room's wait and is still running. Resolves
   * when it finally closes, and its answer is posted then — late, and saying
   * so. Cancelling instead was considered and rejected: silence is the worse
   * failure (room-participation spec, constraint 6).
   *
   * **Settling this promise is what releases the turn's claim**, and nothing
   * else does: `runOne` hands the claim over the moment this field is present.
   * A runner that returns a promise it never settles leaves that agent reading
   * as working for the life of the process. `collectReply`'s ceiling
   * (`room-turn-runner.ts`) is what bounds it in production, so a new runner
   * owes the room the same guarantee — resolve or reject, always, eventually.
   */
  late?: Promise<LateRoomReply>;
  /**
   * The seat's chat was on an account that could not take the turn, so the
   * turn went on in a new chat on another account (DOR-5190, admission's
   * `continue`): the chat it left, the new one, the accounts and why. The room
   * says it once and keeps the seat on the new chat.
   */
  continued?: NonNullable<Extract<HandOverNowAnswer, { kind: 'handed' }>['continued']>;
}

/** The seam between a room and the turn machinery. */
export interface RoomTurnRunner {
  /**
   * Run one turn and resolve with what the agent said.
   *
   * @param request - The room, the agent, its session binding, and the trigger.
   */
  run(request: RoomTurnRequest): Promise<RoomTurnResult>;
  /**
   * Stop a turn that is already running, without waiting for what it would have
   * said.
   *
   * The transport half of RP8's halt verb (room-participation spec §10.4): a
   * control action, reaching the runtime rather than the model. Resolving says
   * only that the interrupt was delivered — the turn's own stream still closes
   * the ordinary way, and the room has already stopped listening by then.
   *
   * Never rejects for "there was nothing to interrupt": a halt races the turn it
   * is halting, and a turn that finished a moment earlier is a successful halt,
   * not a failure.
   *
   * **The answer is the runtime's own {@link InterruptReceipt}**, carried out
   * rather than dropped here (DOR-1425, spec `runtime-interrupt-receipts` §5.2).
   * `not-running` means the runtime had no turn to aim it at: either the turn
   * was already over, or it had not yet reached the point where it can be
   * stopped. `unconfirmed` and `failed` mean the opposite — a turn IS there and
   * nothing DorkOS can see ended it — which the boolean this replaced folded
   * together with the first case.
   *
   * The claim is dropped whatever the receipt says, because a claim held for a
   * turn nobody could interrupt is an indicator with nothing behind it. What the
   * receipt buys is a log an operator can read, and the one place the room could
   * ever say "we could not reach the agent".
   *
   * @param request.sessionId - The session the turn is running on.
   * @param request.agentPath - The agent's directory, which selects its runtime.
   * @returns The receipt naming which of the five endings the stop reached.
   */
  interrupt(request: { sessionId: string; agentPath: string }): Promise<InterruptReceipt>;
}
