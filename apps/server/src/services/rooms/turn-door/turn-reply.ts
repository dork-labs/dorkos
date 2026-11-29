/**
 * Reading a room turn's answer off the turn port (spec `turns-survive-restarts`
 * §3.10 T10a): the room hears its run's turn through `watchSessionEvents` and
 * collects the reply, its waits, its activity and its canvas commands from it,
 * as it did off the chat's projector before rooms started through the port.
 *
 * @module services/rooms/turn-door/turn-reply
 */
import {
  isBlockingInteractionEvent,
  type SessionActivity,
  type SessionEvent,
} from '@dorkos/shared/session-stream';
import { deriveSessionActivity } from '@dorkos/shared/session-activity';
import type { UiCommand } from '@dorkos/shared/schemas';
import { logger } from '../../../lib/logger.js';
import { getRoomService } from '../index.js';
import type { LateRoomReply, RoomTurnWaiting } from '../room-turn-port.js';
import { armLateReplyCeiling } from '../turn-guards/late-reply-ceiling.js';
import {
  failedReply,
  isSlotWaitEvent,
  noteTurnFailure,
  noteTurnWait,
  settleTurnFailure,
  type TurnFailure,
  type TurnWaits,
} from '../turn-guards/turn-waits.js';
import type { RoomTurnDoor } from './door.js';

/**
 * A run's turn as an async stream of its chat events, subscribed at once: the
 * events the door forwards until the turn's end, which throws when the read
 * broke off. Aborting ends it.
 */
function turnEventsOf(
  door: Pick<RoomTurnDoor, 'watchSessionEvents'>,
  runId: string,
  signal: AbortSignal
): AsyncIterable<SessionEvent> {
  const queue: SessionEvent[] = [];
  let over = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  const stop = door.watchSessionEvents(
    runId,
    (event) => {
      queue.push(event);
      wake?.();
    },
    (err) => {
      over = true;
      failure = err;
      wake?.();
    }
  );
  signal.addEventListener('abort', () => wake?.(), { once: true });
  return {
    async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          while (queue.length > 0) yield queue.shift()!;
          if (signal.aborted || over) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
        if (failure && !signal.aborted) throw failure;
      } finally {
        stop();
      }
    },
  };
}

/**
 * Keep the prompts a turn is stopped on, by id: what holds the late ceiling
 * while a person has an answer to give (DOR-3113).
 */
function notePending(event: SessionEvent, pending: Set<string>): void {
  if (isBlockingInteractionEvent(event)) pending.add(event.id);
  if (event.type === 'interaction_resolved') pending.delete(event.id);
}

/**
 * Put one unstamped `ui_command` on the room's canvas, through the single
 * writer.
 *
 * A thin wrapper that DISCARDS the result, because on this path there is nobody
 * to return it to: the turn produced the event and has moved on, so a refusal
 * has no channel back to the model. That is stated rather than hidden — what the
 * design guarantees here instead is that an operation nothing applied is never
 * claimed applied anywhere.
 *
 * Never throws: a canvas that cannot be reached must not take a room turn's
 * reply down with it.
 *
 * @param bounds - The room, the acting member and this turn's dispatch id.
 * @param command - The command the turn produced.
 */
function applyRoomCanvasCommand(
  bounds: {
    roomId: string;
    authorId: string;
    turnId: string;
    cwd?: string;
    worktree?: string | null;
    aheadOfMain?: number | null;
  },
  command: UiCommand
): void {
  try {
    getRoomService().canvas.apply({
      roomId: bounds.roomId,
      authorId: bounds.authorId,
      turnId: bounds.turnId,
      command,
      ...(bounds.cwd !== undefined ? { cwd: bounds.cwd } : {}),
      ...(bounds.worktree ? { worktree: bounds.worktree } : {}),
      // **Carried, like the directory beside it.** The claude-code handler has
      // always passed this; the tap did not, so every document a CODEX,
      // OpenCode or scripted turn put on a room's table recorded "not measured"
      // — and the review surface (spec `canvas-agent-seat` §8) appears only for
      // a copy that is measurably ahead, so those runtimes could never produce
      // one. `undefined` still means "the caller did not say", which is what a
      // room with no files of its own says.
      ...(bounds.aheadOfMain !== undefined ? { aheadOfMain: bounds.aheadOfMain } : {}),
    });
  } catch (err) {
    logger.warn('[rooms] a turn’s canvas command could not be applied', {
      roomId: bounds.roomId,
      turnId: bounds.turnId,
      action: command.action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** One turn's output, once it has closed one way or another. */
export interface CollectedTurn {
  /** The agent's text, or `null` if it said nothing worth posting. */
  text: string | null;
  /** The turn ended in an error, or was given up on at the ceiling. */
  failed: boolean;
  /** Why the turn failed, when it did. */
  failure?: TurnFailure;
  /** How long the turn took, measured from the moment the room subscribed. */
  waitedMs: number;
}

/** What a subscription to one turn's output is collecting. */
export interface ReplyCollector {
  /**
   * The turn's outcome if it closes within the wait deadline, `null` if the
   * deadline passes first. `null` is not "nothing to say" — it is "not yet".
   */
  beforeDeadline: Promise<CollectedTurn | null>;
  /**
   * The same turn's outcome, whenever it eventually closes. Read only after
   * {@link ReplyCollector.beforeDeadline} resolved `null`; it is the answer
   * that gets posted late.
   */
  afterDeadline: Promise<LateRoomReply>;
  /** Stop collecting — the turn never started. */
  cancel(): void;
}

/**
 * The events that end one assistant message and begin the next.
 *
 * There is no message boundary on the durable session stream to read — the
 * normalizer's own doc says turn boundaries are synthesized and nothing carries
 * a message one — so this is the closest honest proxy, and it is exact for the
 * shape that matters. A model that stops to use a tool emits its text and the
 * `tool_use` in ONE message; the result comes back, and everything after it is a
 * NEW message. So text either side of a tool call was never one paragraph, and
 * concatenating it produced the observed `"…before answering.Congrats on…"` —
 * a pre-tool preamble welded to the answer with no space between them.
 *
 * `status_change` is deliberately NOT here, though it does fire at each
 * message's end (the SDK's `message_delta` token count maps onto it). It also
 * fires mid-message, so breaking on it would split single paragraphs at
 * unpredictable points. `thinking_delta` is not here either: reasoning precedes
 * the text of the message it belongs to, so it separates nothing on its own, and
 * anything that follows a tool result is caught by the boundary already.
 */
const MESSAGE_BOUNDARY = new Set(['tool_call', 'tool_result']);

/**
 * How long a turn may sit on a prompt before the room mentions it.
 *
 * **The notice is for a WAIT, not for a pause.** Nearly every gated tool call
 * is answered in seconds by whoever is already looking at that agent, and a
 * durable "Ana is waiting for you to approve something" above every one of
 * those answers would put a permanent line in the room for a state that lasted
 * three seconds — one per gated turn, in every room, forever. Over-participation
 * is the failure mode people actually complain about
 * (`meta/agent-etiquette.md`), and this notice would be the loudest source of
 * it in the product.
 *
 * A minute is the number because of what sits either side of it. Below it are
 * the approvals somebody is already handling, which need no announcement at
 * all. Above it is the incident this notice exists for: agents stopped for
 * twenty to forty-one minutes with nothing said anywhere (DOR-784). And it
 * spends only a tenth of the ten-minute countdown
 * (`SESSIONS.INTERACTION_TIMEOUT_MS`), so a person reading the line still has
 * about nine minutes before the card even parks, and hours before the agent
 * gives up — the room is late to speak, never too late to be useful.
 *
 * Deliberately a constant rather than configuration: it changes how chatty one
 * notice is, never what the room does, and there is no honest guidance to give
 * somebody tuning it (room-presence spec §10). Like every other threshold in
 * this domain it is **unsourced** — `meta/agent-etiquette.md` §9 — and picked to
 * be corrected by using the product.
 */
export const WAITING_NOTICE_GRACE_MS = 60_000;

/**
 * Accumulate a turn's assistant text from the run's own turn, as the turn port
 * forwards its chat events (`watchSessionEvents`, T10a).
 *
 * **Bounded by its own turn, at both ends.** The port forwards only this run's
 * turn, from just after its own `turn_start` to its `turn_end`, so another
 * turn's tail can never be read as this one's answer. Before T10a the room
 * read the chat itself and matched its own `turn_start` by the seq the
 * dispatcher reported, for the reason below. The read starts at this turn's
 * `turn_start` and stops at the matching `turn_end`, which is the same boundary
 * a client renders against. Anchoring only on the cursor was not enough: the
 * session write-lock lets the same room re-acquire (`session-lock.ts`), so a
 * follow-up message while a turn is running starts a second collector whose
 * cursor sits INSIDE the first turn's stream — it then broke at the first
 * turn's `turn_end` and posted its tail, mid-sentence, as the answer to the new
 * message. One question, two posts, the second a fragment of the first.
 *
 * Which `turn_start` is ours: the first one after the cursor that carries our
 * own prompt. `feedProjector` synthesizes exactly one per turn and echoes the
 * `content` it was triggered with, so this is an identity check rather than a
 * heuristic. A `turn_start` with no `userMessage` at all is accepted, because a
 * turn that does not say what triggered it cannot be attributed to anyone else
 * either, and waiting forever for a better one would report every turn as
 * failed.
 *
 * `turn_end` also carries `terminalReason`, which is how a turn that failed is
 * told from one that simply had nothing to say — the two used to be the same
 * `null` here, and the room reported neither.
 *
 * **Text is collected in paragraphs, not one string.** Every `text_delta` in the
 * turn used to be appended to a single buffer, so a message the agent wrote
 * before reaching for a tool was glued to the answer it wrote afterwards, with
 * no separator at all. Each run of deltas between {@link MESSAGE_BOUNDARY}
 * events is kept whole and the runs are joined with a blank line, so nothing is
 * dropped and the post reads the way the agent wrote it.
 *
 * ONE subscription serves both phases. The deadline resolves a race, it does
 * not abort the read: aborting at the deadline is what made a slow turn post
 * either nothing or a half-finished fragment of whatever it had streamed so far.
 *
 * @param door - The turn port, as rooms reach it.
 * @param runId - The run; watched before it is handed over, so nothing is missed.
 * @param bounds.waitMs - How long the room waits before moving on.
 * @param bounds.ceilingMs - When to give up on a turn that never closes.
 * @param bounds.onWaiting - Called when the turn has been stopped for a person
 *   for longer than `graceMs`, and is still stopped.
 * @param bounds.onActivity - Called with the tool this turn just started, and
 *   once with `null` when it can no longer be doing anything.
 * @param bounds.graceMs - How long a prompt may stand before it is mentioned.
 * @param bounds.onProducing - Called once, with the first event this turn's
 *   RUNTIME produced. Everything before it is DorkOS's own bookkeeping — the
 *   `turn_start` is synthesized here, before the runtime is even asked — so this
 *   is the earliest moment the turn is known to exist somewhere that can stop
 *   it (DOR-1424).
 */
export function collectReply(
  door: Pick<RoomTurnDoor, 'watchSessionEvents'>,
  runId: string,
  bounds: {
    waitMs: number;
    ceilingMs: number;
    onWaiting: (waiting: RoomTurnWaiting) => void;
    onActivity: (activity: SessionActivity | null) => void;
    graceMs: number;
    onProducing: () => void;
    /** The room this turn is answering in — where its canvas commands land. */
    roomId: string;
    /** The agent taking the turn, as a room author. What a document is attributed to. */
    authorId: string;
    /**
     * This turn's dispatch id.
     *
     * The SAME id `MessageOpts.roomTurn` carried into the runtime, so the
     * handler's ledger entries and this tap's are one ledger and the per-turn
     * canvas ceiling counts them together.
     */
    turnId: string;
    /**
     * The directory this turn is STANDING in — the one the dispatcher resolved,
     * which in a project room is this agent's own working copy of the room's
     * files and its own folder otherwise.
     *
     * Carried because a file document records the tree it was resolved against,
     * and every later read of it is checked on the READER against that stored
     * directory (spec `room-canvas` §8.1). Without it every document the tap
     * writes records nothing, and the reader rule short-circuits to "anybody may
     * read this" — which is exactly the rule inverted.
     */
    cwd: string;
    /** The agent's copy of the room's files, or `null` for a room without files. */
    worktree: string | null;
    /**
     * Commits this agent's working copy has that the room's `main` does not, as
     * the dispatcher measured them for this turn — the label half of §8, taken
     * as a snapshot at open time. `null` means git could not be asked, which is
     * a different claim from "level with the room".
     */
    aheadOfMain: number | null;
  }
): ReplyCollector {
  const abort = new AbortController();
  const startedAt = Date.now();
  // Waits again while the turn is parked on a person's answer (DOR-3113).
  /** The prompts this turn is stopped on right now, by id: what holds the ceiling. */
  const pending = new Set<string>();
  const ceiling = armLateReplyCeiling(abort, bounds.ceilingMs, {
    hasPendingInteractions: () => pending.size > 0,
  });
  const events = turnEventsOf(door, runId, abort.signal);

  // Never rejects: both phases read this one promise, and the busy path reads
  // neither, so a rejection would surface as an unhandled one.
  /**
   * The grace timer for each wait this turn is in: a prompt, keyed by the
   * interaction's own id so a turn stopped on two prompts at once cancels
   * exactly the one that was answered, or a free slot (`turn-waits.ts`).
   */
  const waitingOn: TurnWaits = new Map();
  /** Drop every outstanding grace timer. The turn is over; the waits are too. */
  const stopWaitingOnEverything = (): void => {
    for (const grace of waitingOn.values()) clearTimeout(grace);
    waitingOn.clear();
  };

  /** Whether this turn has already said it is doing nothing. */
  let cleared = false;
  /**
   * Say the turn is no longer doing anything nameable — at most once.
   *
   * Three endings reach it (the `turn_end` branch, the read failing, and the
   * ceiling or a cancel in the `finally`) and a turn that ends and is then
   * aborted reaches two of them. Once is what the room should hear: a second
   * clear is a second publish for work that was already over.
   */
  const clearActivity = (): void => {
    if (cleared) return;
    cleared = true;
    bounds.onActivity(null);
  };

  const closed: Promise<CollectedTurn> = (async () => {
    /** One assistant message's text, finished. */
    const paragraphs: string[] = [];
    /** The message being streamed right now. */
    let collecting = '';
    /** Close the open paragraph, keeping it only if the agent said something. */
    const endParagraph = (): void => {
      if (collecting.trim() !== '') paragraphs.push(collecting.trim());
      collecting = '';
    };
    /** Whether the runtime behind this turn has produced anything yet. */
    let producing = false;
    let ended = false;
    let failed = false;
    /** What the turn's events said about why it failed, if it did. */
    let failure: Partial<TurnFailure> = {};
    try {
      for await (const event of events) {
        // Past the synthesized `turn_start` (the port forwards what follows it),
        // so this event came off the runtime:
        // the turn is really running, and a Stop that arrived while it was still
        // booting has something to aim at at last (DOR-1424).
        //
        // A `turn_end` is deliberately not "running": it is the turn being over,
        // and re-aiming a stop at a session whose turn has just closed is how a
        // stop meant for one turn lands on the one after it.
        if (!producing && event.type !== 'turn_end' && !isSlotWaitEvent(event)) {
          producing = true;
          bounds.onProducing();
        }
        // A prompt the turn has stopped on, or a free slot it is waiting for
        // (DOR-3012). Reported after {@link WAITING_NOTICE_GRACE_MS} and only
        // if it is STILL true then — see that constant.
        noteTurnWait(event, waitingOn, bounds);
        notePending(event, pending);
        failure = noteTurnFailure(failure, event);
        if (event.type === 'text_delta') collecting += event.text;
        else if (MESSAGE_BOUNDARY.has(event.type)) endParagraph();
        // What the turn is doing, for the room's own live lane (DOR-1351).
        // Derived by the SESSION's function, never a second one: the basename
        // rule, the first-line rule, the host rule and the 40-character
        // truncation are all its, and a second derivation is a second answer
        // that can disagree about one tool call.
        if (event.type === 'tool_call') {
          bounds.onActivity(deriveSessionActivity(event.toolName, event.input) ?? null);
        }
        // **The runtime-neutral half of the canvas seam** (spec `room-canvas`
        // §5.5). A `ui_command` reaches the projector from two kinds of producer.
        // `control_ui` is one CAPABILITY now, shared by every runtime (spec
        // `canvas-agent-seat` §5): it calls the writer itself and STAMPS what it
        // wrote, on claude-code, Codex and OpenCode alike. The scripted test-mode
        // runtime yields an ordinary unstamped `ui_command`, and so would any
        // future producer that emits the event without writing — which is exactly
        // the set this tap owns.
        //
        // **The stamp is the dedupe, and it is the whole of it.** Apply a
        // stamped event here too and every operation the handler performed lands
        // twice: two rows for content with no dedupe key, two counts against the
        // ceiling, two mentions in the turn's one line. Both conformance legs
        // that drive the real handler — claude-code's and Codex's — red at
        // `expected 2 to be 1` the moment the stamp is dropped.
        //
        // What a tap-only producer gives up is stated rather than hidden: its
        // refusal cannot reach the model, because the turn has moved on. The
        // property that holds instead is that an operation nothing applied is
        // never claimed applied anywhere — no row, no frame, and no line.
        if (event.type === 'ui_command' && event.applied === undefined) {
          applyRoomCanvasCommand(bounds, event.command);
        }
        if (event.type === 'turn_end') {
          ended = true;
          failed = event.terminalReason === 'error';
          clearActivity();
          break;
        }
      }
    } catch (err) {
      logger.warn('[rooms] could not read a turn off its session stream', {
        runId,
        error: err instanceof Error ? err.message : String(err),
      });
      failed = true;
      clearActivity();
    } finally {
      ceiling.clear();
      // The turn has ended, one way or another. A prompt it was stopped on can
      // no longer be answered, so a notice about it now would be advice nobody
      // can act on — and a timer outliving its turn is a room that speaks about
      // work that is over.
      stopWaitingOnEverything();
      // The ceiling gave up, or the collector was cancelled. A verb that
      // outlives its turn is the one thing this feature must not do, so every
      // exit says so — and `clearActivity` makes saying it three times cost one
      // publish.
      clearActivity();
      // **The turn's one canvas line, posted here so every ending reaches it** —
      // a turn the ceiling or the deadline killed still reports what it put on
      // the table. Composed from the SERVICE's per-turn ledger rather than from
      // what this loop observed, which is what keeps "has a row" and "is named
      // in the line" the same set: a stamped event that reaches the projector
      // after this collector has settled still has both.
      //
      // Try-wrapped and logged, exactly as the runner wraps
      // `persistSessionRuntime`: posting can fail (a room archived mid-turn, a
      // busy database) and a rejection out of here would surface from a `closed`
      // promise this function documents as never rejecting.
      //
      // **The face comes off FIRST, in its own `try`.** The line and the face
      // are two different promises and only one of them can fail: posting can
      // throw (a room archived mid-turn, a busy database), and sharing a `try`
      // with it would mean the very endings this block exists for — the ones
      // that go wrong — are exactly the ones that leave an agent's face on a tab
      // for a turn that has stopped. Unconditional and silent: the service
      // publishes nothing for an agent that was not looking, which is every turn
      // that never called `read_canvas`.
      try {
        getRoomService().canvas.clearViewing(bounds.roomId, bounds.authorId);
      } catch (err) {
        logger.warn('[rooms] could not take an agent’s face off the canvas', {
          roomId: bounds.roomId,
          authorId: bounds.authorId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      try {
        getRoomService().canvas.finishTurn(bounds.turnId);
      } catch (err) {
        logger.warn('[rooms] could not close out a turn’s canvas line', {
          roomId: bounds.roomId,
          turnId: bounds.turnId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    // Whatever was streaming when the turn closed — or when the ceiling gave up
    // on it — is a paragraph too. An abandoned read still keeps what it heard.
    endParagraph();
    return {
      text: paragraphs.length === 0 ? null : paragraphs.join('\n\n'),
      // A stream that ends without a `turn_end` was aborted — the ceiling, or a
      // cancel. Either way nobody got an answer, which is a failure to report.
      failed: failed || !ended,
      ...(failed || !ended ? { failure: settleTurnFailure(failure, ended) } : {}),
      waitedMs: Date.now() - startedAt,
    };
  })();

  let deadline: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<null>((resolve) => {
    deadline = setTimeout(() => resolve(null), bounds.waitMs);
    deadline.unref?.();
  });

  return {
    beforeDeadline: Promise.race([
      closed.then((turn) => {
        clearTimeout(deadline);
        return turn;
      }),
      passed,
    ]),
    afterDeadline: closed.then((turn) => ({
      text: turn.text,
      waitedMs: turn.waitedMs,
      ...(turn.failed ? failedReply(turn) : {}),
    })),
    cancel: () => {
      abort.abort();
      ceiling.clear();
      clearTimeout(deadline);
      stopWaitingOnEverything();
    },
  };
}
