/**
 * A watcher's fire (spec `one-wake-and-watchers` §5.1, §5.2): the words, the
 * rules a fire's input meets, the `wake_chat` effect it saves with references
 * only, and the transaction that saves both. {@link WakeStore.fire} takes the
 * chat's lock around it; nothing here takes a lock or opens a transaction.
 *
 * @module services/runs/wakes/wake-fire
 */
import { z } from 'zod';
import { and, eq, sql, wakeFires, wakeRegistrations, type Db, type WakeFireRow } from '@dorkos/db';
import { wakeStartKey } from '@dorkos/shared/turn-port';
import { mintFenceNonce } from '../../core/untrusted-text/untrusted-fence.js';
import type { NewEffect } from '../effects/effect-types.js';
import { renderWatcherWake } from './wake-words.js';
import { WakeStoreError, type WakeRegistration } from './wake-types.js';

const DAY_MS = 24 * 60 * 60_000;

/**
 * How long a fire's `wake_chat` effect may wait to make its run (§5.4).
 *
 * @internal Exported for testing.
 */
export const WATCHER_WAKE_NOT_AFTER_MS = 7 * DAY_MS;

/** A fire's words: 1 to 20,000 characters, the same as `ctx.agent.send` (§4.4). */
const FIRE_TEXT_MAX = 20_000;

/** A mini app's event id (§4.1). */
const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/u;

/** The prefix of the core's own event ids, such as the ended notice's (§6.5). */
export const CORE_EVENT_PREFIX = 'dorkos.';

/** Where a fire's run reads its words back: the fire's stored `content` (§5.3 step 4). */
export const WAKE_FIRE_SOURCE = 'wake-fire';

/**
 * A watcher's `wake_chat` payload: references only (§5.2 step 6). The words
 * stay in the fire, so the outbox never holds a mini app's text.
 */
export const WatcherWakePayloadSchema = z.strictObject({
  source: z.literal('watcher'),
  fireId: z.string().min(1),
});

/** What {@link WakeStore.fire} takes. Its registration is named by the mini app that holds it. */
export interface WakeFireInput {
  registrationId: string;
  /** The mini app firing; another's registration answers `not_found`. */
  extensionId: string;
  /** The mini app's manifest name, shown inside the fence. */
  appName: string;
  /** The same change of the same thing always gets the same id (§5.1). */
  eventId: string;
  text: string;
  /** End the registration with this fire (move 2); the wake is the telling. */
  final?: boolean;
}

/**
 * What the wake store writes to the outbox (`EffectStore`): a fire's
 * `wake_chat`, and a moved chat's waiting wakes.
 */
export interface WakeOutbox {
  insert(effect: NewEffect): boolean;
  moveOpenWakes(fromChatKey: string, toChatKey: string, keyPrefixes: readonly string[]): number;
}

/** What a saved or repeated fire answers (§5.1). Refusals throw {@link WakeStoreError}. */
export type WakeFireAnswer =
  { status: 'saved'; fireId: string } | { status: 'repeat'; fireId: string };

/** A fire, as the store answers it. */
export interface WakeFire {
  id: string;
  registrationId: string;
  eventId: string;
  /** The words as the agent reads them, already fenced. */
  content: string;
  fenceNonce: string;
  runId: string | null;
  /** Why it has no run: `kept` waits for a beat's next tick (§10.4 gap 4). */
  outcome: 'dropped' | 'expired' | 'kept' | null;
  firedAt: string;
}

/** The start of every watcher wake's key: `wake:watcher:`. */
export const WATCHER_WAKE_KEY_PREFIX = wakeStartKey('watcher', '');

/**
 * A stored fire as the store answers it.
 *
 * @param row - The row.
 */
export function toWakeFire(row: WakeFireRow): WakeFire {
  return {
    id: row.id,
    registrationId: row.registrationId,
    eventId: row.eventId,
    content: row.content,
    fenceNonce: row.fenceNonce,
    runId: row.runId,
    outcome: row.outcome,
    firedAt: row.firedAt,
  };
}

/**
 * The key a fire's `wake_chat` effect and its run share (§5.2):
 * `wake:watcher:<registrationId>/<eventId>`.
 *
 * @param registrationId - The registration.
 * @param eventId - The mini app's id for the event.
 */
export function watcherWakeKey(registrationId: string, eventId: string): string {
  return wakeStartKey('watcher', `${registrationId}/${eventId}`);
}

/**
 * A mini app's event id as §4.1 allows it. The core's own ids are refused.
 *
 * @param eventId - The id asked for.
 * @throws {WakeStoreError} `invalid_input` otherwise.
 */
export function checkedEventId(eventId: string): string {
  if (!EVENT_ID.test(eventId)) {
    throw new WakeStoreError(
      'invalid_input',
      'An event id is 1 to 128 letters, digits, dots, colons, dashes or underscores.'
    );
  }
  if (eventId.startsWith(CORE_EVENT_PREFIX)) {
    throw new WakeStoreError(
      'invalid_input',
      `Event ids that start "${CORE_EVENT_PREFIX}" are DorkOS's own.`
    );
  }
  return eventId;
}

/** What {@link fireInTransaction} writes with. */
export interface FireWrites {
  db: Db;
  effects: Pick<WakeOutbox, 'insert'>;
  now: number;
  /** The monotonic id factory, so a registration's fires sort in the order saved (§5.3). */
  nextId: (seedTime: number) => string;
  /** The registration, read inside the transaction by its id and its mini app. */
  registration: WakeRegistration | undefined;
  /** The registration's fire with this event id, read inside the transaction. */
  repeatOf: string | undefined;
  /** Whether the registration had all the fires it may in the last hour. */
  rateReached: () => boolean;
}

/**
 * Steps 1 to 7 of §5.2, inside the caller's immediate transaction: refuse, or
 * save the fire, its `wake_chat` effect and the registration's count (and move
 * 2 for a `once` registration or a `final` fire), all or nothing.
 *
 * @param w - The store's writer and what it read in this transaction.
 * @param input - The fire, its event id already checked.
 * @throws {WakeStoreError} `not_found`, `ended`, `rate_limited` or `invalid_input`.
 */
export function fireInTransaction(w: FireWrites, input: WakeFireInput): WakeFireAnswer {
  const reg = w.registration;
  if (!reg) throw new WakeStoreError('not_found', 'No such registration.');
  if (w.repeatOf !== undefined) return { status: 'repeat', fireId: w.repeatOf };
  // The deadline sweep may not have run yet: a passed deadline counts as ended (§5.2 step 3).
  if (reg.state !== 'active' || reg.notAfter <= w.now) {
    const state = reg.state === 'active' ? 'past its deadline' : reg.state;
    throw new WakeStoreError('ended', `This registration already ended: it is ${state}.`);
  }
  if (w.rateReached()) {
    throw new WakeStoreError(
      'rate_limited',
      'This watch fired too often in the last hour. Fire again later.'
    );
  }
  const chars = [...input.text].length;
  if (input.text.trim().length === 0 || chars > FIRE_TEXT_MAX) {
    throw new WakeStoreError(
      'invalid_input',
      `A wake's words are 1 to ${FIRE_TEXT_MAX} characters.`
    );
  }
  const fireId = w.nextId(w.now);
  const nonce = mintFenceNonce();
  const content = renderWatcherWake({
    appName: input.appName,
    extensionId: reg.extensionId,
    label: reg.label,
    eventId: input.eventId,
    text: input.text,
    nonce,
  });
  const firedAt = new Date(w.now).toISOString();
  w.db
    .insert(wakeFires)
    .values({
      id: fireId,
      registrationId: reg.id,
      eventId: input.eventId,
      content,
      fenceNonce: nonce,
      firedAt,
    })
    .run();
  w.effects.insert({
    kind: 'wake_chat',
    key: watcherWakeKey(reg.id, input.eventId),
    sessionId: reg.sessionId,
    payload: { source: 'watcher', fireId } satisfies z.infer<typeof WatcherWakePayloadSchema>,
    delivery: 'repeatable',
    notAfter: w.now + WATCHER_WAKE_NOT_AFTER_MS,
  });
  const last = reg.once || input.final === true;
  w.db
    .update(wakeRegistrations)
    .set({
      fireCount: sql`${wakeRegistrations.fireCount} + 1`,
      lastFiredAt: w.now,
      ...(last ? { state: 'fired' as const, endedBy: 'fire' as const, endedAt: firedAt } : {}),
    })
    .where(and(eq(wakeRegistrations.id, reg.id), eq(wakeRegistrations.state, 'active')))
    .run();
  return { status: 'saved', fireId };
}
