/**
 * A room trigger's waiting run, as the space face keeps it (T10b, spec
 * turns-survive-restarts §3.10).
 *
 * One waiting run for each room and agent: the first entry that selects the
 * agent saves it, at once, with its `start_turn`; each later entry joins it
 * through {@link RoomLine.addTrigger} until its trigger is picked. The run holds
 * no words, only the entries that asked (`RoomHold`), and the turn is built from
 * the room when admission lets it go. `agent_place` orders one agent's waiting
 * room runs across its rooms, first in first out, and "Answer here first" moves
 * one to the front.
 *
 * `agent_place` is one sequence for every waiting room run, not one per agent:
 * a new run takes one above the highest waiting, and a moved one one below the
 * lowest. Ordered within one agent's runs that is exactly the spec's per-agent
 * place, and it needs no agent key at save.
 *
 * @module services/runs/room-line
 */
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import type { EffectStore } from './effects/effect-store.js';
import { StartPayloadSchema, type StartPayload } from './effects/start-payload.js';
import {
  ROOM_TRIGGER_SOURCE,
  roomTriggerRef,
  type RoomHold,
  type RoomTrigger,
} from './room-hold.js';
import type { RunStore, TurnRun } from './run-store.js';
import { continuationWords } from './recovery/continue-after-restart.js';
import type { SpaceTurnPort, WordSource } from './turn-port.js';
import type { RoomOutcomeOwner, RoomOutcomes } from './effects/handlers/room-outcome.js';
import { moveWaitingRun } from './effects/move-waiting-run.js';

/** A room trigger's run to save. */
interface RoomTriggerSave {
  /** The room's seat for the member, when the run is saved: its chat. */
  sessionId: string;
  /**
   * The agent's Mesh id, when known. One that is not a ULID (an old name no start
   * may carry, whose agent runs on no other computer) is left off the run.
   */
  agentId?: string;
  /** What it holds: the room, the member and the first entry. */
  hold: RoomHold;
  /**
   * Past this the run is cancelled `expired`: set when it is saved behind another
   * room's turn (the first trigger plus the late-reply ceiling), else when it is
   * first made to wait on something other than its member's own turn.
   */
  notAfter?: number;
  /** When its turn may be let go first: the collector's wait (epoch ms). */
  availableAt: number;
}

/** One waiting room run with what it holds. */
interface WaitingRoomRun {
  run: TurnRun;
  hold: RoomHold;
  /** Whether its start may be let go now: its collector wait has passed, or it has waited on a slot. */
  due: boolean;
  /** Whether admission has made it wait once: it goes as soon as what it waits on frees. */
  waited: boolean;
  /** When its start falls due (epoch ms): the moment its window closed. */
  availableAt: number;
}

/** What a room trigger's run is saved with, as the space face's other runs are. */
const ROOM_ORIGIN: TurnOrigin = { kind: 'room', externalAuthor: false };

/** The space face's room trigger runs. */
export class RoomLine {
  constructor(
    private readonly deps: {
      runs: RunStore;
      effects: EffectStore;
      now: () => number;
      port: () => SpaceTurnPort;
      /** The chains' owed lines (`post_room_outcome`); absent where no outbox runs. */
      outcomes?: RoomOutcomes;
    }
  ) {}

  /**
   * Register the rooms domain as the writer of each trigger chain's after-turn
   * line from saved facts (`post_room_outcome`, T10b-2).
   *
   * @param owner - What writes a line, or answers `later` while its frame is open.
   * @returns Unregister.
   */
  registerOutcome(owner: RoomOutcomeOwner): () => void {
    return this.deps.outcomes?.register(owner) ?? (() => undefined);
  }

  /**
   * The frame wrote a chain's line, or decided it has none: end the chain's
   * owed line and forget its saved answers, in one write.
   *
   * @param chainId - The chain.
   * @param forget - Forget its saved answers.
   */
  settleOutcome(chainId: string, forget: () => void): void {
    this.deps.outcomes?.settle(chainId, forget);
  }

  /**
   * A run, as the record holds it.
   *
   * @param runId - The run.
   */
  get(runId: string): TurnRun | undefined {
    return this.deps.runs.get(runId);
  }

  /**
   * What a continuation of a turn a restart cut is asked (T10b-2): DorkOS's
   * own words, naming the background work that died with the turn; `undefined`
   * for a run that continues nothing.
   *
   * @param run - The run.
   */
  continuationWordsOf(run: TurnRun): string | undefined {
    const dead = run.continuesRunId !== null ? this.deps.runs.get(run.continuesRunId) : undefined;
    return dead ? continuationWords(dead.lostBackground) : undefined;
  }

  /**
   * The newest run this room has owed this member, in any status.
   *
   * @param roomId - The room.
   * @param authorId - The agent member.
   */
  latestFor(roomId: string, authorId: string): TurnRun | undefined {
    return this.deps.runs.findBySource(roomTriggerRef(roomId, authorId));
  }

  /**
   * Take a waiting run back: a halt, an archive or a leave (§3.10). A run whose
   * launch is under way is not taken back.
   *
   * @param runId - The run.
   * @param why - Kept as its ending detail: `halted`, `left`.
   * @returns Whether it was cancelled.
   */
  withdraw(runId: string, why: string): boolean {
    return this.deps.port().withdraw(runId, why);
  }

  /**
   * Set how long a waiting run may wait: the run's `not_after` and its open
   * start's, in one write. `null` waits as long as what it waits on.
   *
   * @param runId - The run, `queued`.
   * @param notAfter - Epoch ms, or `null`.
   */
  setDeadline(runId: string, notAfter: number | null): void {
    const { runs, effects } = this.deps;
    runs.transaction(() => {
      if (runs.get(runId)?.status !== 'queued') return;
      runs.annotate(runId, { notAfter });
      effects.setStartDeadline(runId, notAfter);
    });
  }

  /** The run record's clock, epoch ms: the one its deadlines and windows are read by. */
  now(): number {
    return this.deps.now();
  }

  /** A slot freed: every room run waiting on one may go now, without a backoff. */
  wake(): void {
    this.deps.effects.wakeAllStarts();
  }

  /** The one timer that tells the worker the earliest waiting window closes, and when. */
  private nudge: { timer: ReturnType<typeof setTimeout>; at: number } | undefined;

  /** The later windows still to close, so each gets its own nudge in turn. */
  private readonly laterNudges = new Set<number>();

  /**
   * Tell the worker when a run's collector window closes, so its turn goes at
   * that moment rather than on the worker's next idle tick (which is never
   * sooner than a second). Only a signal: the run's `available_at` is the truth,
   * and a restart that loses the timer still lets the run go on the next pass.
   * One timer, for the earliest; when it fires it arms the next.
   *
   * @param at - When the window closes, epoch ms.
   */
  nudgeAt(at: number): void {
    if (this.nudge?.at === at) return;
    if (this.nudge && this.nudge.at < at) {
      this.laterNudges.add(at);
      return;
    }
    if (this.nudge) {
      clearTimeout(this.nudge.timer);
      this.laterNudges.add(this.nudge.at);
    }
    const timer = setTimeout(
      () => {
        this.nudge = undefined;
        this.deps.effects.announceWork();
        const next = Math.min(...this.laterNudges);
        this.laterNudges.delete(next);
        if (Number.isFinite(next)) this.nudgeAt(next);
      },
      Math.max(0, at - this.deps.now())
    );
    timer.unref?.();
    this.nudge = { timer, at };
  }

  /**
   * Hear every run move, after its write (the room's lines for a run that
   * ended while it waited).
   *
   * @param hear - Called with the run as moved.
   * @returns Stop hearing.
   */
  watch(hear: (run: TurnRun) => void): () => void {
    return this.deps.port().watch(hear);
  }

  /**
   * Register the rooms domain as the word source of room triggers' runs.
   *
   * @param source - What builds a trigger's turn and hears what became of it.
   * @returns Unregister.
   */
  registerSource(source: WordSource): () => void {
    return this.deps.port().registerSource(ROOM_TRIGGER_SOURCE, source);
  }

  /**
   * Save a room trigger's waiting run and its `start_turn`, in one write. Its
   * place is one above the highest waiting room run's.
   *
   * @param save - The run.
   * @returns The run as stored.
   */
  save(save: RoomTriggerSave): TurnRun {
    const { runs, effects } = this.deps;
    const { agentId } = save;
    return runs.transaction(() => {
      const run = runs.create({
        chatKey: save.sessionId,
        status: 'queued',
        openedBy: 'caller',
        origin: ROOM_ORIGIN,
        sourceRef: roomTriggerRef(save.hold.roomId, save.hold.authorId),
        ...(save.notAfter !== undefined ? { notAfter: save.notAfter } : {}),
        // Above every place ever given, so a run back in line keeps its turn.
        agentPlace: runs.highestAgentPlace() + 1,
        ...(agentId !== undefined && AGENT_ID_PATTERN.test(agentId) ? { agentId } : {}),
      });
      effects.insert({
        kind: 'start_turn',
        key: `start:${run.id}:${run.attempt}`,
        runId: run.id,
        sessionId: run.sessionId,
        payload: payloadOf(save.hold),
        delivery: 'repeatable',
        notAfter: save.notAfter ?? null,
        availableAt: save.availableAt,
      });
      return run;
    });
  }

  /**
   * The waiting run this room owes this member whose trigger is not picked yet.
   *
   * @param roomId - The room.
   * @param authorId - The agent member.
   */
  openFor(roomId: string, authorId: string): WaitingRoomRun | undefined {
    const run = this.deps.runs.findBySource(roomTriggerRef(roomId, authorId));
    if (run?.status !== 'queued') return undefined;
    const waiting = this.waitingOf(run);
    return waiting?.hold.pick === undefined ? waiting : undefined;
  }

  /**
   * Add an entry to a waiting run that has not picked its trigger yet, and move
   * when it falls due, in one write. Refused (`false`) for a run that has picked,
   * or ended: the entry then opens a new run, so no entry is left with no run
   * that owes it a turn.
   *
   * @param runId - The waiting run.
   * @param trigger - The entry and what selection gave it.
   * @param opts.keep - How many entries the list keeps: the newest `rooms.collectMaxEntries`.
   * @param opts.dueAt - When it falls due now, by the collector's rules; absent once it has waited on a slot.
   * @param opts.parked - The run's slot is taken now: it goes as soon as one frees.
   */
  addTrigger(
    runId: string,
    trigger: RoomTrigger,
    opts: { keep: number; dueAt?: number; parked?: boolean }
  ): boolean {
    const { runs, effects } = this.deps;
    return runs.transaction(() => {
      const run = runs.get(runId);
      const waiting = run?.status === 'queued' ? this.waitingOf(run) : undefined;
      if (!waiting || waiting.hold.pick !== undefined) return false;
      const parked = waiting.hold.parked || waiting.waited || opts.parked === true;
      const triggers = [...waiting.hold.triggers, trigger];
      const kept = triggers.slice(-Math.max(1, opts.keep));
      const hold: RoomHold = { ...waiting.hold, parked, triggers: kept };
      const dueAt = parked ? undefined : opts.dueAt;
      return effects.rewriteStartOf(runId, startWith(waiting.start, hold), dueAt);
    });
  }

  /**
   * Save the trigger a run's build picked. A repeated build reads the same pick.
   *
   * @param runId - The run.
   * @param entryId - The picked entry.
   * @returns The pick that stands: this one, or the one saved before.
   */
  pick(runId: string, entryId: string): string | undefined {
    const { runs, effects } = this.deps;
    return runs.transaction(() => {
      const run = runs.get(runId);
      const waiting = run ? this.waitingOf(run) : undefined;
      if (!waiting) return undefined;
      if (waiting.hold.pick !== undefined) return waiting.hold.pick;
      effects.rewriteStartOf(runId, startWith(waiting.start, { ...waiting.hold, pick: entryId }));
      return entryId;
    });
  }

  /**
   * "Answer here first": put a waiting run ahead of every other waiting room
   * run, one place below the lowest. It never stops a turn that is running.
   *
   * @param runId - The run.
   * @returns Whether it moved.
   */
  answerHereFirst(runId: string): boolean {
    const { runs } = this.deps;
    return runs.transaction(() => {
      const run = runs.get(runId);
      if (run?.status !== 'queued' || run.agentPlace === null) return false;
      const first = runs.waitingPlaced()[0];
      if (!first || first.id === run.id) return true;
      runs.annotate(runId, { agentPlace: (first.agentPlace ?? run.agentPlace) - 1 });
      return true;
    });
  }

  /**
   * Move a room's waiting run to the member's new seat, with a new `chat_seq`
   * there, and its waiting start beside it, in one write. Only a `queued` run of
   * origin `room` moves; any other is refused.
   *
   * @param runId - The run.
   * @param chatKey - The new seat's chat, as its runs are kept.
   * @returns Whether it moved.
   */
  moveToChat(runId: string, chatKey: string): boolean {
    const { runs, effects } = this.deps;
    const moved = moveWaitingRun(
      runs,
      effects,
      runId,
      chatKey,
      (run) => run.origin?.kind === 'room',
      this.deps.port()
    );
    return moved !== undefined;
  }

  /** Every waiting room run, lowest place first. */
  waiting(): WaitingRoomRun[] {
    return this.deps.runs
      .waitingPlaced()
      .map((run) => this.waitingOf(run))
      .filter((waiting): waiting is WaitingRoomRun & { start: StartPayload } => !!waiting);
  }

  /**
   * What a room trigger's run holds, read from its start in whatever state:
   * its pick stays readable after the run has started and ended.
   *
   * @param runId - The run.
   */
  holdOf(runId: string): RoomHold | undefined {
    const start = this.deps.effects
      .listForRun(runId)
      .filter((effect) => effect.kind === 'start_turn')
      .at(-1);
    const parsed = StartPayloadSchema.safeParse(start?.payload);
    return parsed.success ? parsed.data.roomTrigger : undefined;
  }

  private waitingOf(run: TurnRun): (WaitingRoomRun & { start: StartPayload }) | undefined {
    const effect = this.deps.effects.openStartOf(run.id);
    const parsed = StartPayloadSchema.safeParse(effect?.payload);
    const hold = parsed.success ? parsed.data.roomTrigger : undefined;
    if (!effect || !parsed.success || !hold) return undefined;
    const waited = (effect.outcome as { waiting?: unknown } | null)?.waiting !== undefined;
    return {
      run,
      hold,
      start: parsed.data,
      due: waited || effect.state === 'leased' || effect.availableAt <= this.deps.now(),
      waited,
      availableAt: effect.availableAt,
    };
  }
}

/** A room trigger's saved start: its folder as its `cwd`, and its hold. */
function payloadOf(hold: RoomHold): StartPayload {
  return StartPayloadSchema.parse({ cwd: hold.agentPath, tier: 'owner', roomTrigger: hold });
}

function startWith(start: StartPayload, hold: RoomHold): StartPayload {
  return { ...start, roomTrigger: hold };
}
