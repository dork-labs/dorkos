/**
 * A watch's end as its chat hears it, and the deadline that ends it (spec
 * `one-wake-and-watchers` §4.2 move 3, §4.5, §5.6, §6.5).
 *
 * **The ended notice.** When a registration ends and its chat must be told,
 * the transaction that ends it also writes a fire with event id
 * `dorkos.ended` and its `wake_chat` effect, keyed
 * `wake:watcher:<registrationId>/dorkos.ended`. One per registration, so the
 * asker is told once, also across a restart. Its words are DorkOS's fixed line
 * for the reason, fenced by `renderWatcherWake`, since the label in it is the
 * mini app's; it is delivered as any fire is, after every earlier fire of its
 * registration (§5.3 step 2).
 *
 * **The deadline.** No timer: `create` saves one more `wake_chat` effect,
 * keyed `wake:watcher:<registrationId>/dorkos.deadline`, that falls due at the
 * registration's `not_after`. The outbox keeps it across any restart, and the
 * worker arms its pass for it as for any effect that falls due later. Its
 * handler (or its `onExpired`, after a long stop) moves a registration still
 * `active` to `expired` and writes the notice; an ended one is left alone.
 *
 * @module services/runs/wakes/wake-ended
 */
import { z } from 'zod';
import { wakeFires, type Db } from '@dorkos/db';
import { mintFenceNonce } from '../../core/untrusted-text/untrusted-fence.js';
import type { NewEffect } from '../effects/effect-types.js';
import {
  WATCHER_WAKE_KEY_PREFIX,
  WATCHER_WAKE_NOT_AFTER_MS,
  watcherWakeKey,
  type WakeOutbox,
  type WatcherWakePayloadSchema,
} from './wake-fire.js';
import type { WakeEndCause, WakeRegistration } from './wake-types.js';
import { renderWatcherWake } from './wake-words.js';

/**
 * The ended notice's event id: the core's own (§6.5).
 *
 * @internal Exported for testing.
 */
export const ENDED_EVENT_ID = 'dorkos.ended';

/** The deadline effect's place in the key space. It never becomes a fire. */
const DEADLINE_EVENT_ID = 'dorkos.deadline';

/**
 * Whether a `wake_chat` key is a watch's deadline: an outbox row that is no
 * wake. Whatever counts a chat's waiting wakes skips it: the chat's count
 * (`wake-view.ts`) reads fires, and this effect never becomes one.
 *
 * @param key - The effect's key.
 * @internal Exported for testing.
 */
export function isWatchDeadlineKey(key: string): boolean {
  return key.startsWith(WATCHER_WAKE_KEY_PREFIX) && key.endsWith(`/${DEADLINE_EVENT_ID}`);
}

/**
 * The fixed line for each end the asking chat is told of (§6.5). An end
 * missing here tells nobody (§4.5): a fire is its own telling, the asking
 * agent cancelled it itself, and a gone chat has nobody to tell.
 */
const ENDED_LINES: Partial<Record<WakeEndCause, string>> = {
  deadline: 'This watch reached its time limit and ended. Nothing more will arrive from it.',
  person: 'A person stopped this watch. Nothing more will arrive from it.',
  app: 'The app stopped this watch. Nothing more will arrive from it.',
  app_removed: 'The app was removed, so this watch ended.',
};

/**
 * The line the asking chat is told when a watch ends this way, or `undefined`
 * when nobody is told (§4.5).
 *
 * @param cause - What ended it.
 */
export function endedLineFor(cause: WakeEndCause): string | undefined {
  return ENDED_LINES[cause];
}

/** A registration's deadline effect: references only. */
export const WatcherDeadlinePayloadSchema = z.strictObject({
  source: z.literal('watcher-deadline'),
  registrationId: z.string().min(1),
});

/**
 * The effect that ends a registration at its deadline (§5.6): due at its
 * `not_after`, and expired seven days later, when its `onExpired` ends it.
 *
 * @param registration - The registration, as saved.
 */
export function deadlineEffect(
  registration: Pick<WakeRegistration, 'id' | 'sessionId' | 'notAfter'>
): NewEffect {
  return {
    kind: 'wake_chat',
    key: watcherWakeKey(registration.id, DEADLINE_EVENT_ID),
    sessionId: registration.sessionId,
    payload: {
      source: 'watcher-deadline',
      registrationId: registration.id,
    } satisfies z.infer<typeof WatcherDeadlinePayloadSchema>,
    delivery: 'repeatable',
    availableAt: registration.notAfter,
    notAfter: registration.notAfter + WATCHER_WAKE_NOT_AFTER_MS,
  };
}

/** What {@link writeEndedNotice} writes with, inside the end's own transaction. */
export interface EndedNoticeWrites {
  db: Db;
  effects: Pick<WakeOutbox, 'insert'>;
  now: number;
  /** The store's monotonic id factory, so the notice sorts after every earlier fire. */
  nextId: (seedTime: number) => string;
  /** The mini app's manifest name, shown inside the fence. */
  appName: string;
}

/**
 * Save the ended notice (§6.5): its fire and its `wake_chat` effect, inside
 * the caller's transaction. A registration that already has one keeps it.
 *
 * @param w - The writer.
 * @param registration - The registration that just ended.
 * @param line - The fixed line for why.
 * @returns Whether this call saved it.
 */
export function writeEndedNotice(
  w: EndedNoticeWrites,
  registration: WakeRegistration,
  line: string
): boolean {
  const fireId = w.nextId(w.now);
  const nonce = mintFenceNonce();
  const saved =
    w.db
      .insert(wakeFires)
      .values({
        id: fireId,
        registrationId: registration.id,
        eventId: ENDED_EVENT_ID,
        content: renderWatcherWake({
          appName: w.appName,
          extensionId: registration.extensionId,
          label: registration.label,
          eventId: ENDED_EVENT_ID,
          text: line,
          nonce,
        }),
        fenceNonce: nonce,
        firedAt: new Date(w.now).toISOString(),
      })
      .onConflictDoNothing()
      .run().changes > 0;
  if (!saved) return false;
  w.effects.insert({
    kind: 'wake_chat',
    key: watcherWakeKey(registration.id, ENDED_EVENT_ID),
    sessionId: registration.sessionId,
    payload: { source: 'watcher', fireId } satisfies z.infer<typeof WatcherWakePayloadSchema>,
    delivery: 'repeatable',
    notAfter: w.now + WATCHER_WAKE_NOT_AFTER_MS,
  });
  return true;
}
