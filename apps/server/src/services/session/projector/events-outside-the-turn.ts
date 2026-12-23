/**
 * Which session events are about the chat rather than part of the turn they
 * arrive during. Read by the session state projector.
 *
 * @module services/session/projector/events-outside-the-turn
 */
import type { SessionEvent } from '@dorkos/shared/session-stream';

/**
 * Events that ride the stream but are NOT part of the turn they arrive during.
 *
 * `inProgressTurn` is the turn's transcript: it is what a cold hydrate replays
 * as the live turn, what a log-backed projector persists as history, and what
 * the client folds into the conversation. Two members belong nowhere near it:
 *
 * - **`turn_end`** closes the window rather than joining it (the original rule).
 * - **`queue_update`** is bookkeeping ABOUT the session, not something the agent
 *   or the person said in it. Letting it in would persist the queue into a
 *   runtime's history and — worse — replay a STALE copy of the queue behind the
 *   snapshot's fresh `queuedMessages` on every reconnect, so a client applying
 *   the turn would overwrite a correct queue with an older one.
 * - **`context_staged`** is the receipt for a stage, which opens no turn (spec
 *   §2.5, task 4.2). It rides the stream so a window can show that a note landed,
 *   but it belongs to no turn's transcript: a staged message is not a turn the
 *   agent ran, and folding it into `inProgressTurn` would attach it to whatever
 *   window happened to be open, or strand it in a phantom one when none is.
 *
 * This is a rule about turn MEMBERSHIP only. It has nothing to do with the
 * reopen predicate (`TURN_REOPENING_STREAM_EVENT_TYPES`, #909), which acts on
 * raw runtime StreamEvents inside `feedProjector`: a `queue_update` never
 * travels that path at all, so it cannot open a window either.
 */
export const EVENTS_OUTSIDE_THE_TURN: ReadonlySet<SessionEvent['type']> = new Set([
  'turn_end',
  'queue_update',
  'context_staged',
  // - **`canvas`** is a change to the session's own table (spec
  //   `canvas-agent-seat` §1.3), and a person opening a document while nothing
  //   is running must not open a turn. A document opened MID-turn must not be
  //   replayed as part of that turn's content either: it is state, durable in
  //   SQLite, and a reader hydrates it from the snapshot.
  'canvas',
  // - **`chat_activity`** is a nudge that this chat's messaging changed (spec
  //   `spin-off-chats` §6), for the same reason `queue_update` is here: it is
  //   about the chat, not the words of the turn running in it.
  'chat_activity',
  // - **`run_update`** is the run record's word on the chat's runs (spec
  //   `turns-survive-restarts` §4.6), whole every time like `queue_update`, and
  //   for its reason: a stale copy replayed inside a turn would undo a fresh one.
  'run_update',
  // - **`wakes_update`** is the wake store's word on the chat's watches (spec
  //   `one-wake-and-watchers` §8.2), whole every time, for `run_update`'s reason.
  'wakes_update',
]);
