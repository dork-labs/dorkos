/**
 * The run record (spec `turns-survive-restarts` §4, ADR 261124-150517): one
 * small DorkOS-owned row per attempt of a turn, so every device can read what
 * became of it, including after the process that ran it is gone.
 *
 * Space side. Turn code never imports this domain; it reports through the
 * facts sink this module registers at startup
 * (`services/session/turn-port/facts.ts`, §3.1). The space face of the turn
 * port (`start`, `get`, `list`, `watch`) is `turn-port.ts`, reached through
 * {@link turnPort}; a space-side caller starts a turn there and nowhere else.
 *
 * @module services/runs
 */
import type { Db } from '@dorkos/db';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { TurnUsageStore, WakeRequest } from '@dorkos/shared/turn-port';
import {
  chatKeyOf,
  getComputerTurnPort,
  isAgentLaunchCapFull,
  isRunHeld,
  dropKeptRow,
  keptRowIds,
  queueRowExists,
  restoreDraftRow,
  setLaunchGate,
  setTurnFactsSink,
  tellSenderTurnLost,
  wakeChat as wakeChatQueue,
  wakeChatForLostWork,
  watchRunEvents,
  watchRunSessionEvents,
  runTurnWaitsOnPerson,
  withDispatchMutex,
  emitWakesUpdate,
  type ComputerTurnPort,
} from '../session/turn-port/index.js';
import { logger } from '../../lib/logger.js';
import { linkingFactsSink } from './run-bindings.js';
import { createTurnUsageStore } from './turn-usage/turn-usage-store.js';
import { freezingAtEnd } from './turn-levels/run-turn-levels.js';
import { afterEndStopWriter } from './turn-levels/after-end-stops.js';
import { RUN_LEASE_RENEW_MS, RunStore, type RunStopRequest, type TurnRun } from './run-store.js';
import { writeStopReceipt, writeStopRequest, type StopRequestRef } from './run-stops.js';
import { pauseRunsOf, type PauseRunsResult } from './pause/pause-runs.js';
import { EffectStore } from './effects/effect-store.js';
import { TurnNotices } from './effects/turn-notices.js';
import { effectHandlers, type EffectHandlerDeps } from './effects/handlers/index.js';
import { EffectWorker } from './effects/worker.js';
import { StartTurns } from './effects/start-turns.js';
import { startTurnHandler, type StartTurnDeps } from './effects/handlers/start-turn.js';
import { wakeChatHandler } from './effects/handlers/wake-chat.js';
import { saveWake, WAKE_SOURCE, wakeWords } from './effects/wakes.js';
import type { WakeStore } from './wakes/wake-store.js';
import { AnnouncingWakeStore, wakeStoreReads } from './wakes/wake-announcer.js';
import { chatWakesOf, wakeAppsByNonce, wakeViewDeps, type WakeView } from './wakes/wake-view.js';
import { WAKE_FIRE_SOURCE } from './wakes/wake-fire.js';
import { wakeFireWords, watchWakeRuns } from './wakes/wake-delivery.js';
import { admit } from './admission.js';
import { SpaceTurnPort, type SpaceTurnPortDeps } from './turn-port.js';
import { chatRunsOf, RunAnnouncer } from './run-view.js';
import { RunRecovery, type BootFacts, type RecoveryReads } from './recovery/run-recovery.js';
import { RESTART_SOURCE, restartWordSource } from './recovery/continue-after-restart.js';
import { restartHandlers } from './recovery/restart-handlers.js';
import { RoomOutcomes } from './effects/handlers/room-outcome.js';
import { ScheduleCap, type ScheduleCapSource } from './schedule-cap.js';
import { WebChatCap } from './web-chat-cap.js';
import { handOverNow } from './hand-over-now.js';
import { handOverPreparedOnce, type PreparedHandoverPort } from './prepared/hand-over.js';
import { RoomLine } from './room-line.js';
import { releaseRoomSlotOnMove, roomTriggerVerdict, type RoomSlotSeat } from './room-admission.js';
import { RUN_ENDS } from './run-turn-stream.js';
import { isUndecided, type RunBootOptions } from './run-types.js';
import { StartPayloadSchema, type StartPayload } from './effects/start-payload.js';
import type { RunSlots } from './effects/handlers/start-turn.js';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';

export { RunStore, type RunEndingDetail, type RunStopRequest, type TurnRun } from './run-store.js';
/**
 * How long a run's lease lasts, for the tests that age one past it.
 *
 * @internal Exported for testing.
 */
export { RUN_LEASE_MS } from './run-store.js';
/**
 * The run facts sink, for the tests that build a record without {@link installRunRecord}.
 *
 * @internal Exported for testing.
 */
export { createRunFactsSink } from './run-facts-sink.js';
export { setQuietTurn } from './effects/turn-notices.js';
export { ExtensionStartIntents } from './extension-start/intents.js';
export type { ScheduleCapSource } from './schedule-cap.js';
export type { RoomSlotHolder, RoomSlotSeat } from './room-admission.js';
export type { RoomHold, RoomTrigger } from './room-hold.js';
export type { RoomLine } from './room-line.js';
export type { RoomOutcomePayload } from './effects/handlers/room-outcome.js';
export type { StopRequestRef } from './run-stops.js';
export {
  RUN_ENDS,
  SpaceTurnPort,
  TurnStartRefusedError,
  type AccountMove,
  type AccountPreview,
  type BuiltTurn,
  type WordSource,
} from './turn-port.js';

/** The run record and its outbox, as one boot holds them. */
export interface RunRecord {
  store: RunStore;
  effects: EffectStore;
  worker: EffectWorker;
  /** The runs that owe their person a "finished" notice (§6.2). */
  notices: TurnNotices;
  /** The space face of the turn port (§3.1). */
  port: SpaceTurnPort;
  /** What a run's moves do to its `start_turn` (§6.2). */
  starts: StartTurns;
  /** A chat's runs as every device reads them (§4.6), by any id the chat answers to. */
  view: (chatId: string) => ChatRun[];
  /** What follows the runs a restart ended (§7.3), and the launch gate's answer (§7.5). */
  recovery: RunRecovery;
  /** The scheduler's cap on task turns at once, as admission reads it (§3.5). */
  scheduleCap: ScheduleCap;
  /**
   * Save one event's wake (§6.2 `wake_chat`, §6.3), and with it the source's
   * own claim on the event when it has one: both commit together, and a claim
   * that answers false saves nothing.
   *
   * @returns Whether this call saved the wake.
   */
  wake: (request: WakeRequest, claim?: () => boolean) => boolean;
  /** Save a run and hand it over now, for a caller that answers its asker at once (T6). */
  handOver: (input: StartTurnInput, opts?: { runId?: string }) => Promise<HandOverNowAnswer>;
  /** Hand over an already-owned prepared attempt on this computer. */
  handOverPrepared: PreparedHandoverPort;
  /** A room trigger's waiting runs (T10b, §3.10): save, add an entry, move, read. */
  line: RoomLine;
  /** The turn usage ledger: what each run's turn used (DOR-5015). */
  usage: TurnUsageStore;
  /** Watchers' registrations and fires (spec `one-wake-and-watchers` §4, §5). */
  wakes: WakeStore;
  /** What people see of watches (one-wake §8): a chat's set, fences by nonce, mini apps. */
  wakeView: WakeView;
  /** A stop or pause asked after a chat's turn ended, onto that run, for its background work (C11-3). */
  afterEndStop: (chatKey: string, request: Pick<RunStopRequest, 'by' | 'via'>) => undefined;
  /**
   * Make the room's slots again from the record, after a restart and before the
   * worker's first pass: one for every live room run (§3.10).
   */
  rebuildRoomSlots: () => void;
}

let installed:
  | (RunRecord & {
      renew: ReturnType<typeof setInterval>;
      onResumed?: RunRecordOptions['onResumed'];
      stopResumes?: () => void;
    })
  | undefined;

/** What {@link createRunRecord} and {@link installRunRecord} need. */
export interface RunRecordOptions extends RunBootOptions {
  /**
   * Whether this process holds a run's owner; defaults to the turn code's own
   * record of it (`isRunHeld`).
   */
  ownerHolds?: (runId: string) => boolean;
  /** What the outbox's handlers need from the rest of the server. */
  handlers?: EffectHandlerDeps;
  /** The computer face the `start_turn` handler calls; defaults to the one startup wired. */
  computer?: () => ComputerTurnPort | undefined;
  /** Mesh's answer for an agent's home, read at call time; absent until Mesh runs. */
  agentHome?: () => ((agentId: string) => string | undefined) | undefined;
  /**
   * Admission's sources (startup passes the pause service's answer) and, in
   * tests, admission itself (§3.5).
   */
  admission?: Partial<Pick<StartTurnDeps, 'admission' | 'admit'>>;
  /** A lifted pause, heard so the runs it held go at once (`AgentPauseService.onResumed`). */
  onResumed?: (listener: () => void) => () => void;
  /**
   * The rooms domain's slots (T10b, §3.10), read when admission asks about a
   * room run. Absent where no rooms domain is wired.
   */
  roomSlots?: () => RoomSlotSeat | undefined;
  /** A person's move's saved seed, taken with the chat's first message (`SpaceTurnPortDeps.takeSeed`). */
  takeSeed?: SpaceTurnPortDeps['takeSeed'];
  /** A cancelled first message's seed, put back (`SpaceTurnPortDeps.returnSeed`). */
  returnSeed?: SpaceTurnPortDeps['returnSeed'];
  /** What recovery reads of runtimes, chats and rooms (§7.2, §7.3); startup passes the answers. */
  recovery?: RecoveryReads;
}

/**
 * Build the run record and its outbox over the machine store, with nothing
 * registered or started. Every move to `ended` wakes the worker, which runs
 * the registry's handlers once started and settles the run.
 *
 * @param db - The machine store.
 * @param opts - This boot's epoch (§6.1), what the handlers need, and in tests the clock.
 * @internal Exported for testing.
 */
export function createRunRecord(db: Db, opts: RunRecordOptions): RunRecord {
  const {
    handlers: handlerDeps,
    computer,
    agentHome,
    admission,
    onResumed: _onResumed,
    recovery: recoveryDeps,
    roomSlots,
    takeSeed,
    returnSeed,
    ...storeOpts
  } = opts;
  // Read per call, never captured: a clock taken while a test fakes `Date` stays frozen.
  const now = opts.now ?? (() => Date.now());
  const effects = new EffectStore(db, { now });
  // A freed slot lets the runs waiting for one look again now, not at their next backoff.
  const scheduleCap = new ScheduleCap(() => effects.wakeAllStarts());
  const webChatCap = new WebChatCap(() => effects.wakeAllStarts());
  // Every slot a run takes the moment admission lets it go.
  const seat = (): RoomSlotSeat | undefined => (roomSlots ?? registeredRoomSlots)();
  const slots: RunSlots = {
    claim: (run, start) => {
      scheduleCap.claim(run);
      webChatCap.claim(run);
      const hold = start?.roomTrigger;
      if (hold) seat()?.take(run.id, hold);
    },
    release: (runId: string) => {
      scheduleCap.release(runId);
      webChatCap.release(runId);
      // A continuation back in line keeps the place its chain held (T10b-2); its end lets it go.
      const run = store.get(runId);
      if (run !== undefined && run.continuesRunId !== null && run.status === 'queued') return;
      seat()?.release(runId);
    },
  };
  // Every created or moved run puts its chat's runs on the chat's stream (§4.6).
  const view = (chatId: string): ChatRun[] => chatRunsOf(store, effects, chatId);
  const announcer = new RunAnnouncer(view);
  // Renewed, and kept from retirement, only while this process holds the run.
  const store: RunStore = new RunStore(db, {
    ownerHolds: isRunHeld,
    ...storeOpts,
    // Its turn's level and marks are frozen for the background work it leaves (C11-3); then a
    // run with nothing to follow it settles on the worker's next pass.
    onEnded: freezingAtEnd(
      () => store,
      now,
      opts.turnLevelAtEnd,
      () => effects.announceWork()
    ),
    // Its `start_turn` settles, goes back to `pending`, or wakes the waiting (read at call time).
    onMoved: (run, from, cause) => {
      // A protected source hears every move back in line with its cause, and
      // every ending after `started`, inside the move's transaction (T11b).
      if (from === 'starting' && run.status === 'queued') port.backInLine(run, cause);
      if (run.status === 'ended' && run.startedAt !== null) port.endedAfterStart(run);
      scheduleCap.onRunMoved(run, from);
      webChatCap.onRunMoved(run, from);
      starts.onRunMoved(run, from);
      recovery.onRunMoved(run, from);
      const slotted = seat();
      if (slotted) releaseRoomSlotOnMove(slotted, run, from);
      // A started run marks what its turn read; a restart's retirement marks it
      // again, so a crash between the two writes cannot show it twice (§3.10).
      const cut = run.ending === 'process_died' || run.ending === 'shutdown';
      if (run.status === 'started' || (run.status === 'ended' && cut && run.startedAt !== null)) {
        port.started(run);
      }
      // A room trigger's chain that ended owes the room its line; a cut one, at its decision.
      if (run.status === 'ended' && from !== 'ended' && !cut) outcomes.owe(run);
      // A continuation that never started ends its chain too (M1): the cut first attempt's line.
      if (run.continuesRunId !== null && run.startedAt === null && RUN_ENDS.has(run.status))
        outcomes.owe(run, 'restart');
      announcer.changed(run.sessionId);
    },
    onChanged: (chatKey) => announcer.changed(chatKey),
    onReadingChanged: (runId) => port.readingChanged(runId),
  });
  const outcomes = new RoomOutcomes({ runs: store, effects, now });
  const line = new RoomLine({ runs: store, effects, now, port: () => port, outcomes });
  // A pause the record is not told of still refuses at the door (`AGENT_PAUSED`).
  const admissionSources = {
    ...(admission?.admission ?? {
      pausedAgent: () => undefined,
      machineFull: isAgentLaunchCapFull,
    }),
    scheduleFull: () => scheduleCap.full(),
    webChatsFull: () => webChatCap.full(),
    opensChat: (runId: string) => starts.opensChat(runId),
    roomRule: (run: TurnRun, start: Pick<StartPayload, 'roomTrigger'>) => {
      const slotted = seat();
      if (!slotted || !start.roomTrigger) return undefined;
      return roomTriggerVerdict(run, start.roomTrigger, { seat: slotted, line, runs: store });
    },
  };
  const admitRun = admission?.admit ?? admit;
  const dispatch = { runs: store, computer: computer ?? getComputerTurnPort };
  const port: SpaceTurnPort = new SpaceTurnPort({
    ...dispatch,
    now,
    effects,
    accountSettings: () => ({ mainForAgents: admissionSources.mainForAgents?.() === true }),
    ...(agentHome ? { agentHome } : {}),
    queueRowExists,
    events: watchRunEvents,
    sessionEvents: watchRunSessionEvents,
    waitsOnPerson: runTurnWaitsOnPerson,
    ...(takeSeed ? { takeSeed } : {}),
    ...(returnSeed ? { returnSeed } : {}),
    starts: (): StartTurns => starts,
    pausedAgent: (agentId, cwd, sessionId) => admissionSources.pausedAgent(agentId, cwd, sessionId),
    preview: (run, start) => {
      if (run.origin === null) return undefined;
      const verdict = admitRun({ ...run, origin: run.origin }, start, {
        runs: store,
        ...admissionSources,
      });
      // A room's run never waits `paused` (§3.5): it is cancelled when it is let go.
      if ('wait' in verdict && verdict.wait === 'paused' && run.origin.kind === 'room')
        return undefined;
      return 'wait' in verdict ? verdict.wait : undefined;
    },
  });
  const starts: StartTurns = new StartTurns(store, effects, () => port, now, wakeChatQueue);
  const recovery = new RunRecovery({
    store,
    effects,
    port,
    now,
    // A dead boot's `once` effect ended at boot is recorded by its kind, as on the worker's pass.
    onUnknown: (effect) => worker.endedUnknown(effect),
    onDecided: (run, decision) => {
      outcomes.decided(run, decision, store.epoch);
      // Not carried on: the place it kept goes now, after the decision commits (T10b-2).
      if (decision !== 'continued') queueMicrotask(() => seat()?.release(run.id));
    },
    chat: {
      keyOf: chatKeyOf,
      restoreDraft: restoreDraftRow,
      dropRow: dropKeptRow,
      tellSender: tellSenderTurnLost,
      wake: wakeChatQueue,
      keptRowIds,
    },
    ...recoveryDeps,
  });
  // A continuation's words, read from the run it continues (§7.4).
  port.registerSource(RESTART_SOURCE, restartWordSource(store));
  // A wake's run reads its words back from the wake (§6.3).
  port.registerSource(WAKE_SOURCE, wakeWords(effects));
  // A watcher's fire takes its chat's lock, as every outbox write for one chat does (step 5 §5).
  // Every change to a chat's watches goes on its stream as `wakes_update` (one-wake §8.2).
  const viewDeps = wakeViewDeps(store, now, handlerDeps?.appOf);
  const wakes = new AnnouncingWakeStore(db, {
    now,
    effects,
    chatLock: (chatKey, fn) => withDispatchMutex(chatKeyOf(chatKey), fn),
    ...wakeStoreReads(handlerDeps),
    view: (chatKey) => chatWakesOf(db, chatKey, viewDeps),
    emit: emitWakesUpdate,
  });
  // A watcher's run reads its words from its fire; a refused one ends its watch (one-wake §5.3).
  port.registerSource(WAKE_FIRE_SOURCE, wakeFireWords(wakes));
  watchWakeRuns(port, wakes);
  const worker = new EffectWorker({
    effects,
    ...dispatch,
    // A dead boot's run whose lease ran out after the boot pass is decided here.
    afterRetire: () => recovery.decidePending(),
    handlers: {
      ...effectHandlers(handlerDeps),
      post_room_outcome: outcomes.handler(),
      wake_chat: wakeChatHandler({
        runs: store,
        effects,
        port,
        wakes,
        now,
        ...(handlerDeps?.chatExists ? { chatExists: handlerDeps.chatExists } : {}),
        ...(handlerDeps?.roomForSession ? { roomForSession: handlerDeps.roomForSession } : {}),
        ...(handlerDeps?.scheduleCeilingOf
          ? { scheduleCeilingOf: handlerDeps.scheduleCeilingOf }
          : {}),
        ...(handlerDeps?.beatOfChat ? { beatOfChat: handlerDeps.beatOfChat } : {}),
      }),
      ...restartHandlers({
        runs: store,
        effects,
        ...(recoveryDeps?.ceilingOf ? { ceilingOf: recoveryDeps.ceilingOf } : {}),
        ...(recoveryDeps?.cwdOf ? { cwdOf: recoveryDeps.cwdOf } : {}),
        continuationRef: (dead) => port.continuationRefOf(dead),
        handOn: (deadRunId, continuationRunId) => seat()?.handOn(deadRunId, continuationRunId),
        wakeLostWork: wakeChatForLostWork,
        release: (key) => recovery.releaseLostWork(key),
      }),
      start_turn: startTurnHandler({
        ...dispatch,
        starts,
        port,
        queueRowExists,
        admission: admissionSources,
        admit: admitRun,
        scheduleCap: slots,
        roomWaits: (run, hold, reason) => seat()?.waiting?.(run, hold, reason),
      }),
    },
    epoch: opts.epoch,
    now,
  });
  const handOverDeps = {
    ...dispatch,
    effects,
    starts,
    port,
    admission: admissionSources,
    admit: admitRun,
    slots,
    now,
  };
  return {
    store,
    effects,
    worker,
    notices: new TurnNotices(effects, now),
    port,
    starts,
    view,
    recovery,
    scheduleCap,
    line,
    usage: createTurnUsageStore(db, store),
    wakes,
    wakeView: {
      ...viewDeps,
      keyOf: chatKeyOf,
      chat: (chatKey) => chatWakesOf(db, chatKey, viewDeps),
      appsByNonce: (chatKeys, nonces) => wakeAppsByNonce(db, chatKeys, nonces),
    },
    afterEndStop: afterEndStopWriter(db, store, opts.endedRunOf),
    rebuildRoomSlots: () => {
      const slotted = seat();
      if (!slotted) return;
      // A continued run keeps its place only until its continuation is made (T10b-2).
      const keeping = store.roomRunsKeepingPlaces().filter((run) => {
        if (run.status !== 'ended' || isUndecided(run)) return true;
        const effect = effects.byKey(`continue:${run.id}`);
        return effect?.state === 'pending' || effect?.state === 'leased';
      });
      const holders = keeping.flatMap((run) => {
        // Its start is done once it started: read the saved one in whatever state.
        const start = effects
          .listForRun(run.id)
          .filter((effect) => effect.kind === 'start_turn')
          .at(-1);
        const room = StartPayloadSchema.safeParse(start?.payload);
        const of = room.success ? (room.data.roomTrigger ?? room.data.room) : undefined;
        return of
          ? [{ runId: run.id, roomId: of.roomId, authorId: of.authorId, agentPath: of.agentPath }]
          : [];
      });
      slotted.rebuild(holders);
    },
    wake: (request, claim) =>
      effects.transaction(() => (claim?.() ?? true) && saveWake(effects, request, now())),
    handOver: (input, handOpts) => handOverNow(handOverDeps, input, handOpts),
    handOverPrepared: (release) => handOverPreparedOnce(handOverDeps, release),
  };
}

/**
 * Open the run record and its outbox over the machine store and register the
 * record as the turn code's facts sink. Live runs this boot owns renew their
 * lease every {@link RUN_LEASE_RENEW_MS} from here on. The worker that carries
 * out the follow-ups waits for {@link startRunEffects}.
 *
 * @param db - The machine store.
 * @param opts - This boot's epoch, what the handlers need, and in tests the clock.
 * @returns The store.
 */
export function installRunRecord(db: Db, opts: RunRecordOptions): RunStore {
  uninstallRunRecord();
  const record = createRunRecord(db, opts);
  const { store } = record;
  setTurnFactsSink(
    linkingFactsSink(db, store, record.notices, record.starts, record.usage, record.wakes)
  );
  // Every launch path asks the gate first (§7.5): turn code reaches it through its seat.
  setLaunchGate(record.recovery);
  const renew = setInterval(() => {
    try {
      store.renewLeases();
    } catch (err) {
      logger.warn('[runs] could not renew run leases', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, RUN_LEASE_RENEW_MS);
  renew.unref?.();
  installed = { ...record, renew, ...(opts.onResumed ? { onResumed: opts.onResumed } : {}) };
  return store;
}

/**
 * Recover the runs a restart ended (§7.3): decide each one, save what follows
 * it, and the lost-work wakes. Called once the server is listening
 * (`startup/steps/after-listen.ts`), before {@link startRunEffects} and before
 * any chat's queue resumes. Never throws.
 *
 * @param facts - What the boot found beside the record: the background-work records.
 */
export function recoverRuns(facts: BootFacts = {}): void {
  installed?.recovery.recoverAtBoot(facts);
}

/**
 * Start the outbox's worker. Called once the server is listening and the
 * notification pipeline exists (`startup/steps/after-listen.ts`), after
 * {@link recoverRuns} and before any chat's queue resumes (§7.3, step 8).
 */
export function startRunEffects(): void {
  if (!installed) return;
  installed.rebuildRoomSlots();
  installed.worker.start();
  // A lifted pause lets the runs it held go now, not at their next backoff (§3.5).
  installed.stopResumes ??= installed.onResumed?.(() => installed?.effects.wakeAllStarts());
}

/** The rooms domain's slots, registered by startup once rooms are wired (T10b). */
let roomSeat: RoomSlotSeat | undefined;

const registeredRoomSlots = (): RoomSlotSeat | undefined => roomSeat;

/**
 * Register the rooms domain's slots, which admission asks about a room run and
 * the record rebuilds at boot (T10b, §3.10). Startup calls it before the
 * effects worker starts; `undefined` unregisters.
 *
 * @param seat - The rooms domain's slots.
 */
export function setRoomSlotSeat(seat: RoomSlotSeat | undefined): void {
  roomSeat = seat;
}

/**
 * Save one event's wake through the run record (§6.2 `wake_chat`, §6.3): the
 * door every wake source uses. A source with a claim of its own on the event
 * (an approval's delivery claim) passes it, so the claim and the wake commit
 * together. Before startup built the record, nothing is saved and it says so.
 *
 * @param request - The wake.
 * @param claim - The source's own write deciding the event is this wake's.
 * @returns Whether this call saved the wake: false for a key already saved,
 *   a claim another holder won, or no record yet.
 */
export function wakeChat(request: WakeRequest, claim?: () => boolean): boolean {
  if (!installed) {
    const { sourceKind, eventId } = request;
    logger.warn('[runs] a wake came before the run record was built', { sourceKind, eventId });
    return false;
  }
  return installed.wake(request, claim);
}

/** The space face of the turn port, or `undefined` before startup wired the run record. */
export function turnPort(): SpaceTurnPort | undefined {
  return installed?.port;
}

/**
 * Save a run and hand it over now (`hand-over-now.ts`, T6): for a caller that
 * answers its own asker at once, a spin-off's first message or a message sent
 * from the web. `undefined` before startup wired the run record.
 *
 * @param input - The start, as the space face's `start()` takes it.
 * @param opts.runId - The run's id, when the caller minted it.
 * @returns What became of the hand-over.
 * @throws {TurnStartRefusedError} When the start is refused before anything is saved.
 */
export function handOverTurn(
  input: StartTurnInput,
  opts?: { runId?: string }
): Promise<HandOverNowAnswer> | undefined {
  return installed?.handOver(input, opts);
}

/**
 * Tell admission the scheduler's cap (`scheduler.maxConcurrentRuns`) and the
 * scheduler's live runs outside the port, or clear it (§3.5, T12). Nothing
 * happens before startup wired the run record.
 *
 * @param source - The scheduler's limit and its other live runs.
 */
export const setScheduleCap = (source: ScheduleCapSource | undefined): void =>
  installed?.scheduleCap.setSource(source);

/** The installed run record and its outbox, or `undefined` before startup wired them. */
export function getRunRecord(): RunRecord | undefined {
  return installed;
}

/**
 * A chat's runs as every device reads them (spec §4.6): what the session
 * snapshot and `GET /api/sessions/:id/runs` carry, and `run_update` repeats.
 * Whatever a gone boot left live in the chat is retired first, as every
 * reader of a chat's live run does. Empty before startup wired the record,
 * and when the record cannot be read: a snapshot must still go out.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatRuns(sessionId: string): ChatRun[] {
  if (!installed) return [];
  try {
    installed.store.liveRunOf(sessionId);
    return installed.view(sessionId);
  } catch (err) {
    logger.warn('[runs] could not read a chat’s runs', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

export { chatWakes } from './wakes/chat-wakes.js';

/** Unregister the run record, stop the worker and stop renewing leases (test isolation). */
export function uninstallRunRecord(): void {
  if (!installed) return;
  installed.worker.stop();
  installed.stopResumes?.();
  clearInterval(installed.renew);
  setTurnFactsSink(undefined);
  setLaunchGate(undefined);
  installed = undefined;
}

/**
 * Write a stop request on a chat's running turn, before the runtime is asked
 * (§4.4), or, with no turn running, on the run that ended last while its
 * background work may still call (C11-3). Never throws: a record that cannot be
 * written must not stop a Stop.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param request - Who asked, and through which door.
 * @returns The request as written, for {@link recordStopReceipt}.
 */
export function recordStopRequest(
  sessionId: string,
  request: Pick<RunStopRequest, 'by' | 'via'>,
  /** Runs the pause already wrote its request on (`pauseOnComputer`): no second. */
  unlessRun?: ReadonlySet<string>
): StopRequestRef | undefined {
  const store = installed?.store;
  if (!store) return undefined;
  try {
    const chatKey = chatKeyOf(sessionId);
    // With no live turn, onto the run that ended last, for its background work (C11-3).
    return (
      writeStopRequest(store, chatKey, request, unlessRun) ??
      installed?.afterEndStop(chatKey, request)
    );
  } catch (err) {
    logger.warn('[runs] could not record a stop request', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/**
 * A pause, told to this computer through its face, in the §4.4 order
 * (`pause/pause-runs.ts`). Never throws.
 *
 * @param agentId - The paused agent.
 */
export const pauseOnComputer = (agentId: string): Promise<PauseRunsResult> =>
  pauseRunsOf(installed?.store, getComputerTurnPort(), agentId);

/**
 * A lifted pause, told to this computer. `resume` answers nothing, so nothing
 * the computer says can clear a pause (Security condition 4).
 *
 * @param id - The agent whose pause was lifted.
 */
export const resumeOnComputer = (id: string) => getComputerTurnPort()?.resume?.(id);

/**
 * Add a stop's receipt to the request {@link recordStopRequest} wrote.
 *
 * @param request - The request {@link recordStopRequest} wrote; nothing happens for `undefined`.
 * @param receipt - What the runtime answered.
 */
export function recordStopReceipt(
  request: StopRequestRef | undefined,
  receipt: { outcome: string }
): void {
  const store = installed?.store;
  if (!store || request === undefined) return;
  try {
    writeStopReceipt(store, request, receipt);
  } catch (err) {
    logger.warn('[runs] could not record a stop receipt', {
      runId: request.runId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * A graceful shutdown: end every turn this boot is running with the ending
 * `shutdown` (§4.4), while SQLite is still open. A turn whose `turn_end` was
 * already seen keeps the ending it recorded, so a turn that finished and was
 * draining background work does not read as cut short. A run still `starting`
 * is left: its runtime never saw its words, and the next boot puts it back in
 * line. A turn past its `turn_end` that still owes its person a "finished"
 * gets it in the same write. Then stops renewing leases.
 *
 * @returns How many runs it ended.
 */
export function markRunsShutdown(): number {
  const store = installed?.store;
  if (!store) return 0;
  // No new pass starts; what the endings below write waits for the next boot.
  installed!.worker.stop();
  let ended = 0;
  try {
    store.transaction(() => {
      for (const run of store.ownTurnsRunning()) {
        store.endTurn(run, 'shutdown');
        // Its `turn_end` was seen: it finished, so a "finished" it still owes
        // is saved with its end, for the next boot to tell (§6.2).
        if (run.ending !== null) installed!.notices.atSettle(store.get(run.id)!);
        ended += 1;
      }
    });
  } catch (err) {
    logger.warn('[runs] could not record the shutdown on running turns', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  clearInterval(installed!.renew);
  return ended;
}
