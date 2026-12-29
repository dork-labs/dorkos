/**
 * A held room trigger is a waiting run (T10b, spec turns-survive-restarts
 * §3.10).
 *
 * The first entry that selects an agent saves one waiting run for the room and
 * member at once, and each later entry joins it until its trigger is picked, so
 * a restart keeps what the agent owes. The turn port's worker lets it go when
 * admission says `go` (the room's slots, first in first out across the agent's
 * rooms), and asks the room to build the turn ({@link letGo}): the room makes
 * the turn's frame there, in whichever process lets it go, picks the trigger as
 * it always has, and hands the turn back through the runner. The frame then
 * writes the room's lines from the turn as before. A run that ended while it
 * waited (its wait ran out, the agent was paused, a halt or a leave) writes
 * today's line for that case ({@link heardRun}).
 *
 * Each function takes the dispatcher as `self`, as the rest of `room-trigger/` does.
 *
 * @module services/rooms/room-trigger/waiting-runs
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { logError, logger } from '../../../lib/logger.js';
import { logRefusal } from '../../telemetry/refusals.js';
import type { BuiltTurn, RoomHold, RoomTrigger, TurnRun, WordSource } from '../../runs/index.js';

/** The computer face's answer to a built turn, as the space face passes it on. */
type HandOverResult = Parameters<NonNullable<WordSource['handed']>>[2];
import type { TriggerReason } from '../addressing.js';
import { toAuthorRef } from '../author-registry.js';
import { agentKey, type TriggerTarget } from '../room-claims.js';
import { collectDueAt, type CollectedTrigger, type RoomCollection } from '../room-collect.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';
import { refusePausedRoomTurn, turnRefusalOf } from '../turn-guards/paused-turn.js';
import type { TriggerCandidate } from './candidates.js';
import { claimPicked } from './claim-collected.js';

/** The `source_ref` kind of a room trigger's run. Mirrors `runs/room-hold.ts`. */
const TRIGGER_REF = 'room-trigger:';

/**
 * Hold one entry for one agent: join the waiting run this room owes the member
 * if its trigger is not picked yet, else save a new one.
 *
 * @param self - The dispatcher.
 * @param room - The room.
 * @param entry - The entry that selected the agent.
 * @param candidate - The agent, and what selection gave the entry.
 * @param arrivedAt - The one clock reading for the whole message.
 */
export function holdTrigger(
  self: RoomTriggerDispatcher,
  room: Room,
  entry: RoomEntry,
  candidate: TriggerCandidate,
  arrivedAt: number
): void {
  const line = self.line;
  if (!line) {
    logger.warn('[rooms] a message could not be held for an agent: the turn port is not wired', {
      roomId: room.id,
      authorId: candidate.authorId,
    });
    return;
  }
  // A raised `rooms.maxConcurrentTurnsPerAgent` frees a place with no turn
  // ending: the runs already waiting go first, before this message is decided.
  self.wakeIfFree(candidate.agentPath);
  const busy = self.busyWith(room.id, candidate.authorId, candidate.agentPath);
  const trigger: RoomTrigger = {
    entryId: entry.id,
    reason: candidate.reason,
    depth: candidate.depth,
    engaged: candidate.engaged
      ? { until: candidate.engaged.until.toISOString(), postsLeft: candidate.engaged.postsLeft }
      : null,
    duringTurn: busy?.where === 'here',
    at: arrivedAt,
  };
  const window = self.deps.collect();
  const open = line.openFor(room.id, candidate.authorId);
  if (open) {
    const at = { first: open.hold.firstAt, newest: arrivedAt };
    const dueAt = collectDueAt(room, window, at, open.hold.triggers.length + 1);
    const joined = line.addTrigger(open.run.id, trigger, {
      keep: window.maxEntries,
      dueAt,
      parked: busy !== null,
    });
    if (joined) {
      if (busy === null) line.nudgeAt(dueAt);
      if (busy?.where === 'elsewhere') {
        self.noteHold(
          room.id,
          candidate.authorId,
          candidate.agentPath,
          open.hold.firstEntryId,
          busy
        );
      }
      return;
    }
  }
  let sessionId: string;
  try {
    const existing = self.deps.store.getRoomSession(room.id, candidate.authorId);
    // A seat minted here records its birth with it (DOR-1692). A person's first
    // send to a direct chat has its own admission path.
    const birth = existing === null && room.kind === 'channel' ? 'minted' : undefined;
    sessionId = self.deps.store.bindRoomSession(
      room.id,
      candidate.authorId,
      existing ?? randomUUID(),
      new Date(arrivedAt).toISOString(),
      birth
    );
  } catch (err) {
    logger.warn('[rooms] could not bind a room session, so this agent was not triggered', {
      roomId: room.id,
      authorId: candidate.authorId,
      entryId: entry.id,
      ...logError(err),
    });
    self.notices.reportSilence(room, entry, candidate, 'unavailable', null);
    return;
  }
  const availableAt =
    busy !== null
      ? arrivedAt
      : collectDueAt(room, window, { first: arrivedAt, newest: arrivedAt }, 1);
  const run = line.save({
    sessionId,
    // A new chat's agent is known nowhere else yet, and its computer is chosen by it (W18).
    agentId: self.deps.agents.byPath(candidate.agentPath)?.id,
    hold: {
      roomId: room.id,
      authorId: candidate.authorId,
      agentPath: candidate.agentPath,
      displayName: candidate.displayName,
      firstEntryId: entry.id,
      firstAt: arrivedAt,
      triggers: [trigger],
      parked: busy !== null,
    },
    // Bounded only while it waits on another room's turn or another holder: behind
    // the member's own turn here it waits as long as that turn runs (`waitedOn`).
    ...(busy?.where === 'elsewhere' ? { notAfter: arrivedAt + self.deps.holdCeilingMs() } : {}),
    availableAt,
  });
  line.nudgeAt(availableAt);
  self.owed.add(run.id);
  self.inFlight += 1;
  if (busy?.where === 'elsewhere') {
    self.noteHold(room.id, candidate.authorId, candidate.agentPath, entry.id, busy);
  }
}

/**
 * The entries a waiting run holds, as a collection: the room's entries now,
 * with the ones since deleted left out.
 *
 * @param self - The dispatcher.
 * @param room - The room.
 * @param hold - What the run holds.
 */
export function collectionOf(
  self: RoomTriggerDispatcher,
  room: Room,
  hold: RoomHold
): RoomCollection {
  const entries: CollectedTrigger[] = [];
  for (const trigger of hold.triggers) {
    const entry = self.deps.store.getEntryById(room.id, trigger.entryId);
    if (!entry) continue;
    entries.push({
      entry,
      depth: trigger.depth,
      engaged: trigger.engaged
        ? { until: new Date(trigger.engaged.until), postsLeft: trigger.engaged.postsLeft }
        : null,
      arrivedDuringTurn: trigger.duringTurn,
      reason: trigger.reason as TriggerReason,
    });
  }
  return {
    room,
    authorId: hold.authorId,
    agentPath: hold.agentPath,
    displayName: self.deps.authors.getById(hold.authorId)?.displayName ?? hold.displayName,
    entries,
  };
}

/**
 * Build a waiting run's turn now that admission let it go (`WordSource.build`):
 * the room makes the turn's frame, picks the trigger (the one a repeat already
 * picked, if any), and answers the words the runner hands over. A run with
 * nothing left to answer is ended with today's line for that case.
 *
 * @param self - The dispatcher.
 * @param run - The run, its slot held.
 * @param hold - What it holds.
 */
export async function letGo(
  self: RoomTriggerDispatcher,
  run: TurnRun,
  hold: RoomHold
): Promise<BuiltTurn> {
  const { store } = self.deps;
  // Stop reached this run once (its saved stop request), and it came back in line
  // since (a turn the runtime opened put it back, or a restart did): it starts nothing.
  if (run.endingDetail.stopRequests?.some((request) => request.via === 'stop')) {
    return { kind: 'nothing', why: 'halted' };
  }
  // Its frame wrote the line already, and a restart came before the room took the
  // run back: the turn is over for the room, so nothing starts (T10b-2).
  if (store.turnAnswers.settled(run.chainId)) return { kind: 'nothing', why: 'line_written' };
  const room = store.getRoom(hold.roomId);
  if (!room || room.archived || store.getMember(room.id, hold.authorId) === null) {
    logger.info('[rooms] a waiting message never ran: the agent is no longer in the room', {
      roomId: hold.roomId,
      authorId: hold.authorId,
      archived: room?.archived ?? null,
    });
    if (room) self.reportLeft(room, collectionOf(self, room, hold));
    return { kind: 'nothing', why: 'left' };
  }
  // The member's last turn here can free its slot (its run ended) a moment
  // before its frame has finished and dropped its claim: wait for that claim,
  // so two frames never share one member's claim (its marks, root and depth).
  if (self.claimed.has(holdKey(hold))) {
    self.bounced.add(holdKey(hold));
    return { kind: 'busy' };
  }
  const collection = collectionOf(self, room, hold);
  const seat = store.getRoomSession(room.id, hold.authorId);
  if (seat && seat !== run.sessionId) self.line?.moveToChat(run.id, seat);
  // A continuation carries its cut first attempt's pick, which already passed the
  // gate and let its siblings go: it asks the continuation words instead (T10b-2).
  const carryOn = self.line?.continuationWordsOf(run);
  if (carryOn === undefined && hold.pick === undefined && gatedOut(self, collection)) {
    return { kind: 'nothing', why: 'not_addressed' };
  }
  const chosen = pickedOf(self, run, hold, collection);
  if (!chosen) return { kind: 'nothing', why: 'nothing_to_answer' };
  if (carryOn === undefined) {
    pickSiblings(self, room, run.id);
    self.comingUp.delete(run.id);
  }
  const sessionId = self.line?.get(run.id)?.sessionId ?? seat;
  const continues = carryOn !== undefined ? { words: carryOn } : undefined;
  const claimed = claimPicked(self, collection, chosen, sessionId, run.chainId, continues);
  if (!claimed) return { kind: 'nothing', why: 'refused' };
  const words = deferred<{ input: StartTurnInput; within: <T>(fn: () => T) => T }>();
  const answer = deferred<HandOverNowAnswer>();
  self.letGos.set(run.id, answer.resolve);
  claimed.target.port = {
    runId: run.id,
    handOver: (input) => {
      // The hand-over runs in this frame's dispatch scope, as when the room
      // handed its turn over itself: the launch and the turn read it.
      words.resolve({ input, within: AsyncLocalStorage.snapshot() });
      return answer.promise;
    },
  };
  self.frames.add(run.id);
  const frame = self.runOne(claimed.room, claimed.entry, claimed.target).then(
    (outcome) => outcome,
    () => 'failed' as const
  );
  void frame.then((outcome) => {
    // A turn past the room's wait still has its line to decide: its late delivery
    // holds the run until it has (`deliver.ts`), so the outbox never decides first.
    const late = self.claimed.get(holdKey(hold))?.dispatchId === claimed.target.dispatchId;
    if (!late) self.frames.delete(run.id);
    self.letGos.delete(run.id);
    if (outcome !== 'busy') {
      self.settleRun(run.id);
      return;
    }
    // Back in line, unless the run ended while its frame was open (its start
    // failed for good, or it expired while it was built): then nothing else
    // will hear that ending, so hear it now, with its line.
    const now = self.line?.get(run.id);
    if (now && now.status !== 'queued') heardRun(self, now);
  });
  const first = await Promise.race([words.promise, frame.then(() => null)]);
  return first
    ? { kind: 'turn', input: first.input, within: first.within }
    : { kind: 'nothing', why: 'failed' };
}

/**
 * What became of a built turn (`WordSource.handed`): the runner hears the
 * computer face's answer, or that its run is back in line, which it reads as
 * a busy chat: no line, and the run waits.
 *
 * @param self - The dispatcher.
 * @param runId - The run.
 * @param result - The computer face's answer, or `undefined`.
 */
export function heardHandOver(
  self: RoomTriggerDispatcher,
  runId: string,
  result: HandOverResult | undefined
): void {
  const tell = self.letGos.get(runId);
  if (!tell) return;
  self.letGos.delete(runId);
  if (!result || result.capFull) {
    tell({ kind: 'refused', runId, reason: 'chat_busy' });
    return;
  }
  const { answer } = result;
  if ('accepted' in answer) {
    // Its seat's account could not take the turn, so admission carried it on in
    // a new chat (DOR-5190): the frame says so once, and keeps the seat there.
    const now = self.line?.get(runId);
    const from = now?.endingDetail.continuedFrom;
    tell({
      kind: 'handed',
      runId,
      ...(result.receipt ? { receipt: result.receipt } : {}),
      ...(now && from
        ? {
            continued: {
              fromChat: from.chat,
              toChat: now.sessionId,
              from: from.from,
              to: from.to,
              why: from.why,
            },
          }
        : {}),
    });
    return;
  }
  // The runner starts a fresh chat at home for a conversation its runtime kept
  // in the room's files, a turn of its own that no room rule sees: it keeps the
  // place the run just gave up, under this frame's dispatch, until the frame ends.
  if (answer.refused === 'room_session_moved') keepPlaceForFresh(self, runId);
  tell({
    kind: 'refused',
    runId,
    reason: answer.refused,
    ...(result.refusal ? { refusal: result.refusal } : {}),
  });
}

/**
 * The run recorded `started` (`WordSource.started`): the member's read cursor
 * moves to the picked trigger's entry, never past it, so an entry that arrived
 * after the pick is still unread. It only moves forward, so a repeat is safe.
 *
 * @param self - The dispatcher.
 * @param run - The run.
 */
export function markStarted(self: RoomTriggerDispatcher, run: TurnRun): void {
  const hold = self.line?.holdOf(run.id);
  if (hold?.pick === undefined) return;
  const entry = self.deps.store.getEntryById(hold.roomId, hold.pick);
  if (entry) self.deps.store.setReadCursor(hold.roomId, hold.authorId, entry.seq);
}

/** How many heard endings {@link RoomTriggerDispatcher.heard} keeps. */
const HEARD_KEPT = 1_000;

/**
 * A run's ending is heard, or its frame has spoken for it: no later move of the
 * run writes a line. Kept to the newest {@link HEARD_KEPT}.
 *
 * @param self - The dispatcher.
 * @param runId - The run.
 */
export function noteHeard(self: RoomTriggerDispatcher, runId: string): void {
  self.heard.add(runId);
  if (self.heard.size > HEARD_KEPT) self.heard.delete(self.heard.values().next().value!);
}

/**
 * A room trigger's run moved. One that ended while it waited, with no frame
 * here, writes today's line for how it ended (its wait ran out: `busy`; the
 * agent was paused: `agent_paused`; its start failed for good: `turn_failed`)
 * and is settled; a halt or a leave wrote its own line when it took the run back.
 *
 * @param self - The dispatcher.
 * @param run - The run, as moved.
 */
export function heardRun(self: RoomTriggerDispatcher, run: TurnRun): void {
  if (!run.sourceRef?.startsWith(TRIGGER_REF)) return;
  if (run.status !== 'cancelled' && run.status !== 'superseded' && run.status !== 'settled') return;
  if (self.frames.has(run.id) || self.heard.has(run.id)) return;
  noteHeard(self, run.id);
  // A chain whose line is written writes none here, across a restart too (T10b-2).
  const lineWritten = self.deps.store.turnAnswers.settled(run.chainId);
  self.comingUp.delete(run.id);
  const hold = self.line?.holdOf(run.id);
  if (!hold) {
    self.settleRun(run.id);
    return;
  }
  const why = run.endingDetail.cancelledBecause;
  // A continuation that never started ends its chain: the chain's own line says so (M1).
  if (
    run.continuesRunId === null &&
    !lineWritten &&
    run.status === 'cancelled' &&
    (why === 'expired' || why === 'paused' || why === 'start_failed')
  ) {
    endedWaiting(self, hold, why);
  }
  // Answered (settled or superseded) is a hold that started; a cancel says why.
  const end =
    run.status !== 'cancelled'
      ? 'started'
      : why === 'expired'
        ? 'expired'
        : why === 'left'
          ? 'left'
          : 'refused';
  self.endHold(hold, end);
  self.settleRun(run.id);
}

/**
 * Take back a room's waiting runs, all of its members' or one's (a halt, an
 * archive, a leave), with `why` as their ending detail. A run whose frame is
 * launching it is not returned: a halt or a leave still takes it back while its
 * turn has not started (`withdraw` cancels only a `queued` run), and its frame ends it.
 *
 * @param self - The dispatcher.
 * @param roomId - The room.
 * @param why - `halted` or `left`.
 * @param authorId - Only this member's, when given.
 * @returns What each taken-back run held.
 */
export function withdrawWaiting(
  self: RoomTriggerDispatcher,
  roomId: string,
  why: 'halted' | 'left',
  authorId?: string
): RoomHold[] {
  const line = self.line;
  if (!line) return [];
  const taken: RoomHold[] = [];
  for (const waiting of line.waiting()) {
    if (waiting.hold.roomId !== roomId) continue;
    if (authorId !== undefined && waiting.hold.authorId !== authorId) continue;
    // A run its frame is launching is the frame's to end, but a Stop or a leave still
    // holds: one whose turn has not started yet is taken back too, or the computer
    // starts it afterwards (a hand-over accepted after it). Its frame ends its hold.
    if (self.frames.has(waiting.run.id)) {
      line.withdraw(waiting.run.id, why);
      continue;
    }
    if (line.withdraw(waiting.run.id, why)) taken.push(waiting.hold);
  }
  return taken;
}

/**
 * Hold an entry for an agent again, as a new trigger: a re-seat after a usage
 * limit answers the message it could not (`reseat.ts`). Nothing is held for a
 * message the agent has since read, or for a room or member that is gone.
 *
 * @param self - The dispatcher.
 * @param roomId - The room.
 * @param entryId - The entry to answer.
 * @param target - The turn that could not answer it.
 */
export function answerAgain(
  self: RoomTriggerDispatcher,
  roomId: string,
  entryId: string,
  target: TriggerTarget
): void {
  const { store, authors } = self.deps;
  const room = store.getRoom(roomId);
  const entry = store.getEntryById(roomId, entryId);
  const record = authors.getById(target.authorId);
  const member = store.getMember(roomId, target.authorId);
  if (!room || room.archived || !entry || !record || !member || member.lastReadSeq >= entry.seq) {
    self.receipts.clear(roomId, target.authorId, entryId);
    return;
  }
  holdTrigger(
    self,
    room,
    entry,
    {
      authorId: target.authorId,
      agentPath: target.agentPath,
      displayName: target.displayName,
      author: toAuthorRef(record),
      depth: target.depth,
      engaged: target.engaged,
      reason: target.reason ?? 'mention',
    },
    self.line?.now() ?? Date.now()
  );
  if (authors.getById(entry.authorId)?.kind === 'human')
    self.receipts.mark(roomId, entry, target.authorId);
}

/**
 * A waiting run was made to wait: it is no longer coming up, a slot wait shows
 * the room who is in the way, and how long it may wait is set (§3.10, `notAfter`). Behind
 * its own member's turn here it has no deadline: it waits as long as that turn
 * runs, as the in-memory hold did. Waiting on anything else (another room's
 * turn, a chat another holder has) it is bounded by `rooms.lateReplyCeilingMinutes`
 * from when that wait began, and past it the room writes its `busy` line.
 *
 * @param self - The dispatcher.
 * @param run - The run, as admission read it.
 * @param hold - What it holds.
 * @param reason - Why it waits.
 */
export function waitedOn(
  self: RoomTriggerDispatcher,
  run: TurnRun,
  hold: RoomHold,
  reason: 'chat_busy' | 'agent_busy'
): void {
  // A run made to wait is not about to work: its context line goes.
  self.comingUp.delete(run.id);
  // Waiting on a slot, the room shows it held behind whoever is in the way.
  const busy =
    reason === 'agent_busy' ? self.busyWith(hold.roomId, hold.authorId, hold.agentPath) : null;
  if (busy?.where === 'elsewhere') {
    self.noteHold(hold.roomId, hold.authorId, hold.agentPath, hold.firstEntryId, busy);
  }
  const ownTurn =
    reason === 'chat_busy' && self.slots.holdTaken(hold.roomId, hold.authorId, run.id);
  if (ownTurn) {
    if (run.notAfter !== null) self.line?.setDeadline(run.id, null);
    return;
  }
  const line = self.line;
  if (run.notAfter === null && line)
    line.setDeadline(run.id, line.now() + self.deps.holdCeilingMs());
}

/** The line a run that ended while it waited writes, as the in-memory hold wrote it. */
function endedWaiting(
  self: RoomTriggerDispatcher,
  hold: RoomHold,
  why: 'expired' | 'paused' | 'start_failed'
): void {
  const room = self.deps.store.getRoom(hold.roomId);
  if (!room || room.archived) return;
  const newest = collectionOf(self, room, hold).entries.at(-1)?.entry;
  if (!newest) return;
  const agent = {
    authorId: hold.authorId,
    displayName: self.deps.authors.getById(hold.authorId)?.displayName ?? hold.displayName,
  };
  if (why === 'expired') {
    // What it waited on, in true words: while another room's turn holds the
    // agent's place it has been working in another chat; with no room turn in
    // the way, something else had its own chat here (a person typing into it).
    // Behind its own turn here it has no deadline to run out.
    const busyWith = self.slots.heldBy(hold.agentPath) > 0 ? 'held-too-long' : 'unknown';
    self.notices.reportSilence(room, newest, agent, 'busy', null, { busyWith });
    return;
  }
  // Its start kept failing until the worker gave up: the turn never started,
  // which a room has always said as a failed turn.
  if (why === 'start_failed') {
    self.notices.reportSilence(room, newest, agent, 'failed', null);
    return;
  }
  const refused = pausedRefusal(hold);
  self.notices.reportSilence(room, newest, agent, 'paused', null, refused ?? {});
}

/** What the room says of a paused agent, read the way a turn the pause refused reads it. */
function pausedRefusal(hold: RoomHold): ReturnType<typeof turnRefusalOf> {
  try {
    refusePausedRoomTurn({ cwd: hold.agentPath, agentPath: hold.agentPath, sessionId: null });
  } catch (err) {
    return turnRefusalOf(err);
  }
  return null;
}

/** Whether the room's response gate keeps the agent out of this collection (tier 1). */
function gatedOut(self: RoomTriggerDispatcher, collection: RoomCollection): boolean {
  if (self.deps.responseGate() === 'off') return false;
  let verdict: ReturnType<RoomTriggerDispatcher['routeCollection']> = null;
  try {
    verdict = self.routeCollection(collection);
  } catch (err) {
    logger.warn('[rooms] the response gate could not judge a message, so the turn ran', {
      roomId: collection.room.id,
      authorId: collection.authorId,
      entryId: collection.entries.at(-1)?.entry.id,
      ...logError(err),
    });
  }
  if (verdict === null) return false;
  logRefusal('[rooms] an agent stayed out of a conversation it was not part of', {
    reason: 'not_addressed_to_me',
    visibility: 'chosen',
    roomId: collection.room.id,
    authorId: collection.authorId,
    entryId: collection.entries.at(-1)?.entry.id,
    dispatchId: null,
    detail: { tier: 1, rule: verdict.rule, entries: collection.entries.length },
  });
  return true;
}

/** The trigger a run answers: the one its first build picked, else picked now and saved. */
function pickedOf(
  self: RoomTriggerDispatcher,
  run: TurnRun,
  hold: RoomHold,
  collection: RoomCollection
): ReturnType<RoomTriggerDispatcher['chooseTrigger']> {
  const saved = hold.pick;
  if (saved !== undefined) {
    const index = collection.entries.findIndex((held) => held.entry.id === saved);
    const held = collection.entries[index];
    if (!held) return null;
    return { held, decision: { allowed: true, depth: held.entry.cascadeDepth + 1 }, index };
  }
  const chosen = self.chooseTrigger(collection);
  if (!chosen) return null;
  const pick = self.line?.pick(run.id, chosen.held.entry.id) ?? chosen.held.entry.id;
  if (pick === chosen.held.entry.id) return chosen;
  return pickedOf(self, run, { ...hold, pick }, collection);
}

/**
 * A turn answers a MOMENT (RP8): the other members' runs in this room that
 * came due with this one pick their triggers with it, as one sweep claimed
 * every batch that closed together before running any. So a reply this turn posts opens a
 * new run for them, judged by the guard on its own, rather than joining the
 * one the person's message already owes them.
 */
function pickSiblings(self: RoomTriggerDispatcher, room: Room, runId: string): void {
  const line = self.line;
  if (!line) return;
  const all = line.waiting();
  const moment = all.find((waiting) => waiting.run.id === runId)?.availableAt;
  if (moment === undefined) return;
  for (const waiting of all) {
    const { run, hold } = waiting;
    if (run.id === runId || hold.roomId !== room.id || hold.pick !== undefined) continue;
    // Due in the same moment, not a later one: a reply this sweep posts is news.
    if (waiting.availableAt > moment) continue;
    const collection = collectionOf(self, room, hold);
    // Judged here as the one sweep judged every batch before claiming any: a
    // saved pick skips the gate at its own build, so a sibling the gate
    // excuses ends now, never picked and never named as coming up.
    if (gatedOut(self, collection)) {
      line.withdraw(run.id, 'not_addressed');
      continue;
    }
    const chosen = self.chooseTrigger(collection);
    if (!chosen) continue;
    line.pick(run.id, chosen.held.entry.id);
    self.comingUp.set(run.id, { authorId: hold.authorId, since: new Date().toISOString() });
  }
}

/** Hold the member's place for the fresh chat a moved session starts, under the frame's claim. */
function keepPlaceForFresh(self: RoomTriggerDispatcher, runId: string): void {
  const hold = self.line?.holdOf(runId);
  const claim = hold ? self.claimed.get(holdKey(hold)) : undefined;
  if (!claim) return;
  self.slots.take(claim.dispatchId, {
    roomId: claim.roomId,
    authorId: claim.authorId,
    agentPath: claim.agentPath,
  });
}

/** A promise and its resolver. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The room key of a hold, as the dispatcher's maps are keyed. */
function holdKey(hold: Pick<RoomHold, 'roomId' | 'authorId'>): string {
  return agentKey(hold.roomId, hold.authorId);
}
