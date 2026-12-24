/**
 * The computer face of the turn port (spec `turns-survive-restarts` §3.3): the
 * one door into turn code that `services/runs` may import (§3.4).
 *
 * It hands out the face startup installed (`start`, `withdraw`, `holds`; built
 * over this Mac's dispatcher by `computer-turn-port.ts`, which nothing on the
 * space side imports), the facts sink the run record registers with, and the few
 * reads the space side needs of this computer: how a chat is named the way
 * its queue rows are, whether a queue row still holds a run's words, and
 * whether every launch slot is taken (admission, §3.5). A protected source's
 * acceptance service (`services/conversations/private-messages`) reaches the queue store's
 * types and a protected row's lock identity through here too. Recovery (§7) reaches
 * the launch gate's seat, a restarted turn's queue row and the lost-work wake
 * through here too.
 *
 * @module services/session/turn-port
 */
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { ChatWakes } from '@dorkos/shared/wake-schemas';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { getMessageQueueStore } from '../message-queue-store.js';
import { peekProjector } from '../session-state-projector.js';
import { queueKeyOf } from '../resolution/session-key-registry.js';

export {
  isRunHeld,
  requireRecordSink,
  runAgentOf,
  setRunAgentResolver,
  setTurnFactsSink,
  turnFacts,
  type DispatcherRunFeed,
  type LaunchVerdict,
  type ObservedTurnEnd,
  type QueueRowExit,
  type TurnFactsSink,
} from './facts.js';
export {
  getComputerTurnPort,
  setComputerTurnPort,
  type ComputerTurnPort,
  // Staged for W15 (DOR-5163, specs/space-computer-contract step table, "new child:
  // turn.start"): kept for the computer side over the wire. Remove the tags when W15 uses them.
  /** @public Staged for W15 (DOR-5163). */
  type HandOverReceipt,
  /** @public Staged for W15 (DOR-5163). */
  type HandOverRefusal,
  type HandOverResult,
} from './computer-face.js';
export type { ExtensionStartHandover } from './extension-start.js';
// The computer's pause set (§5.6, C17): the space fills it at boot; turn code reads it.
export { fillPauseSet, type PauseEntry } from './pause/pause-set.js';
export { setTurnHeldSink } from './pause/turn-held.js';
export { queueKeyOf as chatKeyOf } from '../resolution/session-key-registry.js';
// What a protected source's acceptance service (`services/conversations/private-messages`, space side) needs of
// this computer: the queue store it hands a claimed message to, and a protected row's lock identity.
export type { MessageQueueStore, QueuedMessageRecord } from '../message-queue-store.js';
export { privateSourceRowId } from '../message-dispatcher/private-source-row.js';
// A chat's lock: every outbox write for one chat is made inside it (step 5 §5), a watcher's fire too.
export { withDispatchMutex } from '../message-dispatcher/state.js';
export { runTurnWaitsOnPerson, watchRunEvents, watchRunSessionEvents } from './run-events.js';
export { isAgentLaunchCapFull } from '../launch/launch-cap.js';
export type { LaunchReservation } from './computer-face.js';
export {
  setLaunchGate,
  wakeChat,
  /** @public Staged for W15 (DOR-5163, specs/space-computer-contract); see `launch-gate.ts`. */
  type LaunchGate,
} from './launch-gate.js';
export { dropKeptRow, keptRowIds, restoreDraftRow, tellSenderTurnLost } from './restart-rows.js';
export {
  wakeCutShortChat as wakeChatForLostWork,
  type WakeOutcome,
} from '../runtime-turns/wake-cut-short-work.js';

/**
 * Whether a queue row still holds its words (a run handed over through the
 * port that took a row is never handed over again while it does, §6.2).
 *
 * @param queueMessageId - The row.
 */
export function queueRowExists(queueMessageId: string): boolean {
  return getMessageQueueStore()?.get(queueMessageId) !== undefined;
}

/**
 * The ids of a chat's rows waiting in line, head first: what a waiting run's
 * place in line is read from (spec §4.6), never stored twice.
 *
 * @param chatKey - The chat, by any id it answers to.
 */
export function waitingRowOrder(chatKey: string): string[] {
  return (getMessageQueueStore()?.list(queueKeyOf(chatKey)) ?? []).map((row) => row.id);
}

/**
 * Put a chat's runs on its durable stream as one `run_update` (spec §4.6).
 * Only the run record calls this, after the write that changed a run: the
 * computer face carries the event to the chat's stream and decides nothing.
 * A no-op when nobody watches the chat; the next snapshot reads the record.
 *
 * @param chatKey - The chat, by any id it answers to.
 * @param runs - The chat's runs as every device reads them, read only when someone watches.
 */
export function emitRunUpdate(chatKey: string, runs: () => ChatRun[]): void {
  const projector = peekProjector(queueKeyOf(chatKey));
  if (!projector) return;
  // Narrowed member by member: `Omit<SessionEvent, 'seq'>` keeps only the union's shared keys.
  const event: Omit<Extract<SessionEvent, { type: 'run_update' }>, 'seq'> = {
    type: 'run_update',
    runs: runs(),
  };
  projector.ingest(event);
}

/**
 * Put a chat's watches on its durable stream as one `wakes_update` (spec
 * `one-wake-and-watchers` §8.2). Only the wake store's announcer calls this,
 * after a write that changed a watch or a fire: the computer face carries the
 * event and decides nothing. A no-op when nobody watches the chat.
 *
 * @param chatKey - The chat, by any id it answers to.
 * @param wakes - The chat's watches, read only when someone watches.
 */
export function emitWakesUpdate(chatKey: string, wakes: () => ChatWakes): void {
  const projector = peekProjector(queueKeyOf(chatKey));
  if (!projector) return;
  const event: Omit<Extract<SessionEvent, { type: 'wakes_update' }>, 'seq'> = {
    type: 'wakes_update',
    wakes: wakes(),
  };
  projector.ingest(event);
}
