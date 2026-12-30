/**
 * `wake_chat` (spec `turns-survive-restarts` §6.2, §6.3; T7, DOR-5215): make
 * the run one event's wake asks for, through the space face, keyed by the
 * wake's own key (`wake:<sourceKind>:<eventId>`).
 *
 * **Safe to repeat by key.** A run its key already made means an earlier
 * attempt made it and died before this effect was marked done: the effect is
 * done, and nothing is made twice. Otherwise the run is made and the effect
 * marked done in one transaction (§6.4), so neither commits without the other.
 *
 * **A chat that is gone.** A wake that asked for a stored chat
 * (`onlyIfChatExists`) and finds none is dropped: an event can outlive its
 * chat, and a wake must never start a new one.
 *
 * **Refused at the door.** A start the space face refuses (words past the cap,
 * an agent nobody answers to) is dropped with its reason: asking again cannot
 * change it.
 *
 * **A watcher's wake** (spec `one-wake-and-watchers` §5.3) names only its
 * fire; its delivery is `wakes/wake-delivery.ts`, in this same handler. So is
 * a watch's deadline (§5.6): due at the registration's `not_after`, it ends a
 * watch still waiting and writes its ended notice. A watcher's wake that
 * expires before its run is made tells the person once (§5.4).
 *
 * **A refused schedule's wake** (DOR-4545) names only the schedule and its runs;
 * its delivery, and what follows one that ends with no turn, is
 * `effects/refused-schedule.ts`.
 *
 * @module services/runs/effects/handlers/wake-chat
 */
import { WakeRequestSchema } from '@dorkos/shared/turn-port';
import { logger } from '../../../../lib/logger.js';
import type { RunStore } from '../../run-store.js';
import { TurnStartRefusedError, type SpaceTurnPort } from '../../turn-port.js';
import { letGoOfWakeWords, WAKE_SOURCE } from '../wakes.js';
import {
  deliverRefusedSchedule,
  REFUSED_SCHEDULE_SOURCE,
  refusedScheduleNotDelivered,
  type RefusedSchedules,
} from '../refused-schedule.js';
import type { EffectStore } from '../effect-store.js';
import type { EffectHandler } from '../worker.js';
import {
  deliverWatcherWake,
  endWatchAtDeadline,
  type WatcherDeliveryDeps,
} from '../../wakes/wake-delivery.js';
import { WatcherDeadlinePayloadSchema } from '../../wakes/wake-ended.js';
import { CORE_EVENT_PREFIX, WatcherWakePayloadSchema } from '../../wakes/wake-fire.js';
import { wakeNotDeliveredNotice, watchLeftBehindNotice } from '../wake-not-delivered.js';

/** What the handler needs. */
export interface WakeChatDeps {
  runs: Pick<RunStore, 'findByStartKey' | 'transaction'>;
  /**
   * The outbox, where a wake that ends with no run lets go of its words (§6.2),
   * and where a watcher's expired wake writes the person's notice (one-wake §5.4).
   */
  effects: Pick<EffectStore, 'get' | 'replacePayload' | 'insert'>;
  port: Pick<SpaceTurnPort, 'start'>;
  /**
   * Whether a chat is stored anywhere, probed in a folder. Handed in at
   * startup: the answer is the runtime's. Absent, every chat counts as stored.
   */
  chatExists?: (sessionId: string, cwd: string) => Promise<boolean>;
  /** The wake store, for a watcher's wake. Absent, such a wake is dropped. */
  wakes?: WatcherDeliveryDeps['wakes'];
  /** The room a chat is bound to, if any (`WatcherDeliveryDeps.roomForSession`). */
  roomForSession?: WatcherDeliveryDeps['roomForSession'];
  /** A scheduled run's chat's own level (`WatcherDeliveryDeps.scheduleCeilingOf`). */
  scheduleCeilingOf?: WatcherDeliveryDeps['scheduleCeilingOf'];
  /** Whose beat a chat is (`WatcherDeliveryDeps.beatOfChat`). */
  beatOfChat?: WatcherDeliveryDeps['beatOfChat'];
  /** Where a chat stays after its agent left (`WatcherDeliveryDeps.staysOn`). */
  staysOn?: WatcherDeliveryDeps['staysOn'];
  /** The tasks domain's reads for a refused schedule's wake (DOR-4545). */
  refusedSchedules?: RefusedSchedules;
  /** The clock, epoch ms, for what an expiry writes. */
  now?: () => number;
}

/**
 * Which kind of `wake_chat` a payload is, by its `source` (one-wake §5.3, §5.6):
 * a watcher's fire, a watch's deadline, a refused schedule's (DOR-4545), or, with
 * no `source` at all, a T7 wake (every wake saved before watchers, and every
 * DorkOS wake since). Any other `source` is one this build does not know.
 */
type WakeChatSource =
  'watcher' | 'watcher-deadline' | typeof REFUSED_SCHEDULE_SOURCE | 'wake' | 'unknown';

/** The kind of `wake_chat` a payload is. */
function sourceOf(payload: unknown): WakeChatSource {
  if (typeof payload !== 'object' || payload === null || !('source' in payload)) return 'wake';
  const { source } = payload;
  return source === 'watcher' || source === 'watcher-deadline' || source === REFUSED_SCHEDULE_SOURCE
    ? source
    : 'unknown';
}

/**
 * The handler.
 *
 * @param deps - The record, the space face and the runtime's answer for a chat.
 */
export function wakeChatHandler(deps: WakeChatDeps): EffectHandler {
  return {
    async handle(effect, ctx) {
      const source = sourceOf(effect.payload);
      if (source === 'unknown') {
        logger.warn('[runs] a wake names a source this build does not know', {
          effectId: effect.id,
          key: effect.key,
        });
        return { kind: 'drop', reason: 'unknown_source' };
      }
      if (source === REFUSED_SCHEDULE_SOURCE) return deliverRefusedSchedule(deps, effect, ctx);
      if (source === 'watcher') {
        const watcher = WatcherWakePayloadSchema.safeParse(effect.payload);
        if (!watcher.success) return { kind: 'drop', reason: 'unreadable_payload' };
        if (!deps.wakes) return { kind: 'drop', reason: 'no_wake_store' };
        const { wakes, runs, port, effects, roomForSession, scheduleCeilingOf } = deps;
        const { beatOfChat, staysOn } = deps;
        return deliverWatcherWake(
          {
            wakes,
            runs,
            port,
            noteLeftBehind: (watch, at) => {
              effects.insert(watchLeftBehindNotice(watch, at));
            },
            ...(staysOn ? { staysOn } : {}),
            ...(roomForSession ? { roomForSession } : {}),
            ...(scheduleCeilingOf ? { scheduleCeilingOf } : {}),
            ...(beatOfChat ? { beatOfChat } : {}),
          },
          effect,
          watcher.data.fireId,
          ctx
        );
      }
      if (source === 'watcher-deadline') {
        const deadline = WatcherDeadlinePayloadSchema.safeParse(effect.payload);
        if (!deadline.success) return { kind: 'drop', reason: 'unreadable_payload' };
        if (!deps.wakes) return { kind: 'drop', reason: 'no_wake_store' };
        return endWatchAtDeadline(
          { wakes: deps.wakes, runs: deps.runs },
          deadline.data.registrationId,
          ctx
        );
      }
      const wake = WakeRequestSchema.safeParse(effect.payload);
      if (!wake.success) return { kind: 'drop', reason: 'unreadable_payload' };
      const made = deps.runs.findByStartKey(effect.key);
      if (made) return { kind: 'done', outcome: { runId: made.id, again: true } };
      const { start, onlyIfChatExists } = wake.data;
      if (onlyIfChatExists && deps.chatExists) {
        const stored = await deps.chatExists(start.sessionId, onlyIfChatExists.cwd);
        if (!stored) return { kind: 'drop', reason: 'session_gone' };
      }
      try {
        const runId = deps.runs.transaction(() => {
          const answer = deps.port.start({
            ...start,
            startKey: effect.key,
            sourceRef: `${WAKE_SOURCE}:${effect.id}`,
          });
          ctx.markDone({ runId: answer.runId });
          return answer.runId;
        });
        return { kind: 'done', outcome: { runId } };
      } catch (err) {
        if (err instanceof TurnStartRefusedError) return { kind: 'drop', reason: err.reason };
        throw err;
      }
    },
    onEnded(effect) {
      const source = sourceOf(effect.payload);
      if (source === 'watcher') {
        // A fire that ended with no run (dropped, or failed for good) gets its outcome, so it
        // never holds a later fire of its registration (one-wake §5.3 step 2). One kept for a
        // beat already has its outcome, which `dropFire` never overwrites.
        const watcher = WatcherWakePayloadSchema.safeParse(effect.payload);
        if (watcher.success && !deps.runs.findByStartKey(effect.key)) {
          deps.wakes?.dropFire(watcher.data.fireId);
        }
        return;
      }
      if (source === REFUSED_SCHEDULE_SOURCE)
        refusedScheduleNotDelivered(deps, effect, nowOf(deps));
      if (source !== 'wake') return;
      // Ended with no run (dropped, or failed for good): its words go now. A
      // wake that made its run lets go of them when that run ends.
      if (!deps.runs.findByStartKey(effect.key)) letGoOfWakeWords(deps.effects, effect.id);
    },
    onExpired(effect) {
      const source = sourceOf(effect.payload);
      if (source === 'watcher') {
        const watcher = WatcherWakePayloadSchema.safeParse(effect.payload);
        if (watcher.success) expireWatcherWake(deps, effect.id, watcher.data.fireId);
        return;
      }
      if (source === 'watcher-deadline') {
        // DorkOS was stopped past the deadline effect's own week: the watch still ends, told once.
        const deadline = WatcherDeadlinePayloadSchema.safeParse(effect.payload);
        if (deadline.success) deps.wakes?.expireAtDeadline(deadline.data.registrationId);
        return;
      }
      if (source === REFUSED_SCHEDULE_SOURCE)
        refusedScheduleNotDelivered(deps, effect, nowOf(deps));
      if (source !== 'wake') return;
      letGoOfWakeWords(deps.effects, effect.id);
      // Nobody waits on a wake: its source moved on long ago. Kept for the record.
      logger.info('[runs] a wake passed its deadline before its turn was asked for', {
        effectId: effect.id,
        key: effect.key,
      });
    },
  };
}

/** The handler's clock, epoch ms. */
const nowOf = (deps: Pick<WakeChatDeps, 'now'>): number => (deps.now ?? Date.now)();

/**
 * A watcher's fire whose wake passed its deadline before its run was made:
 * its outcome and the person's one notice, in the expiry's own transaction
 * (one-wake §5.4). The chat is not woken to say so. DorkOS's own ended notice
 * gets its outcome but no inbox row: it was never the app's update.
 */
function expireWatcherWake(deps: WakeChatDeps, effectId: string, fireId: string): void {
  const fire = deps.wakes?.fireById(fireId);
  if (!fire || fire.runId !== null || fire.outcome !== null) return;
  deps.wakes?.expireFire(fire.id);
  const registration = deps.wakes?.get(fire.registrationId);
  if (!registration || fire.eventId.startsWith(CORE_EVENT_PREFIX)) return;
  deps.effects.insert(
    wakeNotDeliveredNotice(
      { fireId: fire.id, sessionId: registration.sessionId, extensionId: registration.extensionId },
      nowOf(deps)
    )
  );
  logger.info('[wakes] a watcher wake passed its deadline before its turn was asked for', {
    effectId,
  });
}
