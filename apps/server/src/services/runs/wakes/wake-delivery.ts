/**
 * The `wake_chat` handler's work for a watcher (spec `one-wake-and-watchers`
 * §5.3): make the run one fire asks for, in the chat its registration names,
 * in the order the registration's fires were saved. It adds no second effect
 * and no second handler: `handlers/wake-chat.ts` hands a watcher's payload
 * here. Besides it, a watch's deadline (§5.6), the reader of a fire's words
 * (`wake-fire:<fireId>`) and the run watch that ends a registration whose wake
 * the computer refused. A fire for a watch a beat's chat holds starts no turn:
 * it is kept for the beat's next tick (§10.4 gap 4, `beat-items.ts`).
 *
 * @module services/runs/wakes/wake-delivery
 */
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { logger } from '../../../lib/logger.js';
import type { RunStore, TurnRun } from '../run-store.js';
import { LEFT_BEHIND } from '../run-types.js';
import { TurnStartRefusedError, type SpaceTurnPort, type WordSource } from '../turn-port.js';
import type { EffectAnswer, EffectContext } from '../effects/effect-handler.js';
import type { TurnEffect } from '../effects/effect-types.js';
import { CORE_EVENT_PREFIX, WAKE_FIRE_SOURCE } from './wake-fire.js';
import type { BeatOfChat, WakeStore } from './wake-store.js';

/** A watch that ended because its chat stays on the computer its agent left. */
interface LeftBehindWatch {
  /** The update that found it so. */
  fireId: string;
  /** The watch. */
  watchId: string;
  /** Its chat. */
  sessionId: string;
  /** Its app. */
  extensionId: string;
}

/** How soon a fire held behind an earlier one of its registration looks again (§5.3 step 2). */
const WATCHER_ORDER_RETRY_MS = 1_000;

/** How soon a fire whose chat's beat records could not be read looks again. */
const BEAT_LOOKUP_RETRY_MS = 30_000;

/** The computer's refusals that mean the chat cannot be woken (§5.3). */
const UNREACHABLE_CHAT = new Set(['chat_not_found', 'chat_not_reachable', LEFT_BEHIND]);

/** What a watcher's delivery needs. */
export interface WatcherDeliveryDeps {
  wakes: Pick<
    WakeStore,
    | 'get'
    | 'fireById'
    | 'earlierFireWaits'
    | 'recordFireRun'
    | 'dropFire'
    | 'expireFire'
    | 'endForUnreachableChat'
    | 'expireAtDeadline'
    | 'keepFireForBeat'
    | 'refuseFireForBeat'
  >;
  runs: Pick<RunStore, 'findByStartKey' | 'transaction'>;
  port: Pick<SpaceTurnPort, 'start'>;
  /** Save the person's notice about a watch whose chat stays behind, in the open transaction. */
  noteLeftBehind: (watch: LeftBehindWatch, now: number) => void;
  /** Where a chat stays after its agent left (W18); `undefined` when it can take a turn. */
  staysOn?: (sessionId: string) => object | undefined;
  /**
   * The room a chat is bound to, if any: space data, read from the rooms
   * domain, which startup hands in. Absent, no chat counts as a room's.
   */
  roomForSession?: (sessionId: string) => string | undefined;
  /**
   * The strictest mode of every schedule that ran in a chat, as a level, read
   * by the chat's id from the tasks domain, which startup hands in (§4.6, O14).
   * Absent, or `undefined` for the chat, the wake sends no ceiling of its own,
   * and the computer face's ask stop is its only bound.
   */
  scheduleCeilingOf?: (sessionId: string) => TurnPermissionLevel | undefined;
  /**
   * Whose beat a chat is, with every chat that agent's beats ran in, read from
   * the heartbeats domain, which startup hands in (§10.4 gap 4). Absent, or
   * `undefined` for the chat, it is no beat's chat; `unconfirmed` for a chat
   * started as a beat that no beat record names.
   */
  beatOfChat?: (sessionId: string) => BeatOfChat | 'unconfirmed' | undefined;
}

/**
 * Deliver one watcher fire (§5.3 steps 1 to 6). Every ending writes its rows
 * and settles the effect in one transaction.
 *
 * @param deps - The wake store, the run record, the space face, and the rooms and schedules reads.
 * @param effect - The `wake_chat` effect, leased to this worker.
 * @param fireId - The fire its payload names.
 * @param ctx - The clock and the in-transaction finish.
 */
export function deliverWatcherWake(
  deps: WatcherDeliveryDeps,
  effect: TurnEffect,
  fireId: string,
  ctx: EffectContext
): EffectAnswer {
  const fire = deps.wakes.fireById(fireId);
  const registration = fire && deps.wakes.get(fire.registrationId);
  if (!fire || !registration) return { kind: 'drop', reason: 'fire_gone' };
  // A start that already made the run (a handler that ran twice) answers it: one run.
  const made = deps.runs.findByStartKey(effect.key);
  if (made || fire.runId !== null || fire.outcome !== null) {
    deps.runs.transaction(() => {
      if (made) deps.wakes.recordFireRun(fire.id, made.id);
      ctx.markDone({ runId: made?.id ?? fire.runId, again: true });
    });
    return { kind: 'done' };
  }
  if (deps.wakes.earlierFireWaits(fire)) {
    return { kind: 'wait', retryAt: ctx.now() + WATCHER_ORDER_RETRY_MS };
  }
  // The room part of the reach check is space data, so the space side reads it (§4.6).
  if (deps.roomForSession?.(registration.sessionId) !== undefined) {
    deps.runs.transaction(() => {
      deps.wakes.dropFire(fire.id);
      deps.wakes.endForUnreachableChat(registration.id);
      ctx.markDone({ dropped: 'room_bound' });
    });
    return { kind: 'done' };
  }
  // A beat's chat is never woken: its fire waits for the beat's next tick (§10.4 gap 4, P37).
  const beat = beatOf(deps, registration.sessionId);
  // Whose beat it is could not be read: the chat may be a beat's, so neither wake nor end it.
  if (beat === 'unread') return { kind: 'wait', retryAt: ctx.now() + BEAT_LOOKUP_RETRY_MS };
  if (beat) {
    keepForBeat(deps, beat, fire.id, registration, ctx);
    return { kind: 'done' };
  }
  if (deps.staysOn?.(registration.sessionId)) {
    endLeftBehind(deps, fire, registration, ctx);
    return { kind: 'done' };
  }
  // A scheduled run's chat keeps its schedule's own mode as a bound (§4.6, Security's ruling).
  const ceiling = deps.scheduleCeilingOf?.(registration.sessionId);
  try {
    deps.runs.transaction(() => {
      const answer = deps.port.start({
        origin: { kind: 'watcher-wake' },
        sessionId: registration.sessionId,
        content: fire.content,
        sourceRef: `${WAKE_FIRE_SOURCE}:${fire.id}`,
        startKey: effect.key,
        // A mini app's send passes the owner tier on a Mac; the outside mark bounds it (§5.3).
        tier: 'owner',
        ...(ceiling ? { permissionCeiling: ceiling } : {}),
        ...(registration.askedByAgentId ? { agentId: registration.askedByAgentId } : {}),
      });
      deps.wakes.recordFireRun(fire.id, answer.runId);
      ctx.markDone({ runId: answer.runId });
    });
    return { kind: 'done' };
  } catch (err) {
    if (!(err instanceof TurnStartRefusedError)) throw err;
    // Asking again cannot change the answer: dropped, never retried (§5.3 step 5).
    deps.runs.transaction(() => {
      deps.wakes.dropFire(fire.id);
      ctx.markDone({ dropped: err.reason });
    });
    return { kind: 'done' };
  }
}

/**
 * End a watch whose chat stays on the computer its agent left (W18): the chat
 * takes no turn, so its fire is dropped, and the person is told once for the
 * watch. DorkOS's own ended notice was never the app's update, so it raises no
 * card. One transaction, with the effect's end.
 */
function endLeftBehind(
  deps: Pick<WatcherDeliveryDeps, 'wakes' | 'runs' | 'noteLeftBehind'>,
  fire: { id: string; eventId: string },
  registration: { id: string; sessionId: string; extensionId: string },
  ctx: EffectContext
): void {
  const { id: registrationId, sessionId, extensionId } = registration;
  deps.runs.transaction(() => {
    deps.wakes.dropFire(fire.id);
    deps.wakes.endForUnreachableChat(registrationId);
    if (!fire.eventId.startsWith(CORE_EVENT_PREFIX))
      deps.noteLeftBehind(
        { fireId: fire.id, watchId: registrationId, sessionId, extensionId },
        ctx.now()
      );
    ctx.markDone({ dropped: 'stays_on' });
  });
  logger.info('[wakes] a watch ended: its chat stays on another computer', { registrationId });
}

/**
 * Whose beat a chat is, from the beat records; `unread` when they could not
 * be read, so the chat may be a beat's: it is not woken, and its watch is not
 * ended for a lookup that may work on the next try.
 */
function beatOf(
  deps: Pick<WatcherDeliveryDeps, 'beatOfChat'>,
  sessionId: string
): BeatOfChat | 'unconfirmed' | 'unread' | undefined {
  try {
    return deps.beatOfChat?.(sessionId);
  } catch (err) {
    logger.warn('[wakes] could not read whose beat a chat is; trying again', {
      error: err instanceof Error ? err.message : String(err),
    });
    return 'unread';
  }
}

/**
 * Keep a fire whose watch a beat's chat holds, and settle its effect, in one
 * transaction. Only a watch the beat records confirm the beat's own agent
 * asked for is kept (Security, O13): one with no asker, another agent's, or
 * one in a beat's chat no beat record names, is dropped, its watch ended as a
 * room's chat's is, and recorded.
 */
function keepForBeat(
  deps: Pick<WatcherDeliveryDeps, 'wakes' | 'runs'>,
  beat: BeatOfChat | 'unconfirmed',
  fireId: string,
  registration: { id: string; sessionId: string; askedByAgentId: string | null },
  ctx: EffectContext
): void {
  const asker = registration.askedByAgentId;
  deps.runs.transaction(() => {
    if (beat === 'unconfirmed' || asker === null || asker !== beat.agentId) {
      deps.wakes.refuseFireForBeat(fireId, registration.id);
      ctx.markDone({ dropped: 'not_this_beats_agent' });
      return;
    }
    const chatKeys = [...new Set([registration.sessionId, ...beat.chatKeys])];
    deps.wakes.keepFireForBeat(fireId, { agentId: beat.agentId, chatKeys });
    ctx.markDone({ kept: 'beat' });
  });
}

/**
 * A watch's deadline effect fell due (§4.2 move 3, §5.6): end the
 * registration `expired` with its ended notice, and settle the effect, in one
 * transaction. One that already ended is left alone; one whose deadline is
 * still ahead waits for it.
 *
 * @param deps - The wake store and the run record's transaction.
 * @param registrationId - The registration the effect names.
 * @param ctx - The in-transaction finish.
 */
export function endWatchAtDeadline(
  deps: Pick<WatcherDeliveryDeps, 'wakes' | 'runs'>,
  registrationId: string,
  ctx: EffectContext
): EffectAnswer {
  return deps.runs.transaction((): EffectAnswer => {
    const answer = deps.wakes.expireAtDeadline(registrationId);
    if (typeof answer === 'object') return { kind: 'wait', retryAt: answer.notYet };
    ctx.markDone({ deadline: answer });
    return { kind: 'done' };
  });
}

/**
 * The reader of a watcher wake's words: the fire's stored `content`, by its id.
 *
 * @param wakes - The wake store.
 */
export function wakeFireWords(wakes: Pick<WakeStore, 'fireById'>): WordSource {
  return { read: (fireId) => wakes.fireById(fireId)?.content };
}

/**
 * Hear a fire's run cancelled because the computer could not find its chat or
 * may not wake it (`chat_not_found`, `chat_not_reachable`), and end the fire's
 * registration `chat_gone` if it is still `active` (§5.3). Nobody is told; the
 * space side learns it from its own run record.
 *
 * @param port - The space face.
 * @param wakes - The wake store.
 * @returns A function that stops listening.
 */
export function watchWakeRuns(
  port: Pick<SpaceTurnPort, 'watch'>,
  wakes: Pick<WakeStore, 'get' | 'fireById' | 'endForUnreachableChat'>
): () => void {
  return port.watch((run) => {
    const fireId = unreachableFireOf(run);
    if (fireId === undefined) return;
    const fire = wakes.fireById(fireId);
    // A watch carried to another chat since is not ended by its old chat's refusal.
    if (!fire || wakes.get(fire.registrationId)?.sessionId !== run.sessionId) return;
    try {
      wakes.endForUnreachableChat(fire.registrationId);
    } catch (err) {
      logger.error('[wakes] could not end a watch whose chat cannot be woken', {
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/** The fire of a watcher's run the computer refused for its chat, or `undefined`. */
function unreachableFireOf(run: TurnRun): string | undefined {
  if (run.status !== 'cancelled' || run.origin?.kind !== 'watcher-wake') return undefined;
  if (!UNREACHABLE_CHAT.has(run.endingDetail.cancelledBecause ?? '')) return undefined;
  const prefix = `${WAKE_FIRE_SOURCE}:`;
  return run.sourceRef?.startsWith(prefix) ? run.sourceRef.slice(prefix.length) : undefined;
}
