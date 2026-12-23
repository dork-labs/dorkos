/**
 * What a person sees of a chat's watches (spec `one-wake-and-watchers` §8.2,
 * §8.4): the watches it waits on, the fires it has had no turn for yet, and
 * the watches that ended with a line to show. Read from the wake tables, so it
 * lives beside the store (§4.3: only this folder reads them).
 *
 * The waiting count is read from fires, never from the outbox, so a watch's
 * deadline effect (`isWatchDeadlineKey`) is never counted: it never becomes a fire.
 *
 * @module services/runs/wakes/wake-view
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  wakeFires,
  wakeRegistrations,
  type Db,
} from '@dorkos/db';
import type {
  ChatWakes,
  EndedWatch,
  PendingWake,
  WakeRegistrationView,
} from '@dorkos/shared/wake-schemas';
import type { WakeRegistration } from './wake-types.js';

/** How long an ended watch keeps its history line: as long as its row is kept (§4.2). */
const ENDED_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** The most of each list one chat carries. A chat holds at most 20 active watches (§4.4). */
const MOST_SHOWN = 50;

/** The ends a chat shows a line for (§8.2): not a fire, not the agent's own cancel, not a gone chat. */
const ENDS_WITH_A_LINE = ['deadline', 'person', 'app', 'app_removed'] as const;

/** What the view needs to know about a mini app and a run. */
export interface WakeViewDeps {
  /** The mini app's name and whether it is on; `undefined` when it is not installed. */
  appOf: (extensionId: string) => { name?: string; on: boolean } | undefined;
  /** Whether a run still waits to start its turn (`queued`). */
  runWaits: (runId: string) => boolean;
  /** Now, epoch ms. */
  now: () => number;
}

/** A mini app's name as a person reads it: its manifest name, else its id. Never throws. */
export function appNameIn(deps: Pick<WakeViewDeps, 'appOf'>, extensionId: string): string {
  try {
    return deps.appOf(extensionId)?.name?.trim() || extensionId;
  } catch {
    return extensionId;
  }
}

/** Whether a mini app is on. One that is not installed counts as off. Never throws. */
function appOn(deps: Pick<WakeViewDeps, 'appOf'>, extensionId: string): boolean {
  try {
    return deps.appOf(extensionId)?.on ?? false;
  } catch {
    return false;
  }
}

/**
 * One registration as `wakes.list` answers it (§8.1).
 *
 * @param registration - The registration, as the store answers it.
 * @param deps - Where its mini app's name is read.
 */
export function registrationView(
  registration: WakeRegistration,
  deps: Pick<WakeViewDeps, 'appOf'>
): WakeRegistrationView {
  return {
    id: registration.id,
    sessionId: registration.sessionId,
    extensionId: registration.extensionId,
    appName: appNameIn(deps, registration.extensionId),
    label: registration.label,
    watches: registration.watchesRef,
    state: registration.state,
    endedBy: registration.endedBy,
    notAfter: registration.notAfter,
    fireCount: registration.fireCount,
    lastFiredAt: registration.lastFiredAt,
    createdAt: registration.createdAt,
    endedAt: registration.endedAt,
  };
}

/**
 * A chat's watches as the `wakes_update` event and the snapshot carry them.
 *
 * @param db - The machine store.
 * @param chatKey - The chat, by its canonical key.
 * @param deps - Mini apps, runs and the clock.
 */
export function chatWakesOf(db: Db, chatKey: string, deps: WakeViewDeps): ChatWakes {
  const watching = db
    .select()
    .from(wakeRegistrations)
    .where(and(eq(wakeRegistrations.sessionId, chatKey), eq(wakeRegistrations.state, 'active')))
    .orderBy(asc(wakeRegistrations.notAfter), asc(wakeRegistrations.id))
    .limit(MOST_SHOWN)
    .all()
    .map((row) => ({
      id: row.id,
      appName: appNameIn(deps, row.extensionId),
      label: row.label,
      notAfter: row.notAfter,
      appOn: appOn(deps, row.extensionId),
    }));

  // Newest first so the bound keeps the latest, then put back in the order they were saved.
  const pending: PendingWake[] = db
    .select({
      id: wakeFires.id,
      runId: wakeFires.runId,
      extensionId: wakeRegistrations.extensionId,
    })
    .from(wakeFires)
    .innerJoin(wakeRegistrations, eq(wakeFires.registrationId, wakeRegistrations.id))
    .where(and(eq(wakeRegistrations.sessionId, chatKey), isNull(wakeFires.outcome)))
    .orderBy(desc(wakeFires.id))
    .all()
    .filter((fire) => fire.runId === null || deps.runWaits(fire.runId))
    .slice(0, MOST_SHOWN)
    .reverse()
    .map((fire) => ({
      fireId: fire.id,
      runId: fire.runId,
      appName: appNameIn(deps, fire.extensionId),
    }));

  const since = new Date(deps.now() - ENDED_SHOWN_MS).toISOString();
  const ended: EndedWatch[] = db
    .select()
    .from(wakeRegistrations)
    .where(
      and(
        eq(wakeRegistrations.sessionId, chatKey),
        inArray(wakeRegistrations.endedBy, [...ENDS_WITH_A_LINE]),
        gt(wakeRegistrations.endedAt, since)
      )
    )
    .orderBy(desc(wakeRegistrations.endedAt))
    .limit(MOST_SHOWN)
    .all()
    .reverse()
    .flatMap((row) =>
      row.endedAt && isEndWithALine(row.endedBy)
        ? [
            {
              id: row.id,
              appName: appNameIn(deps, row.extensionId),
              label: row.label,
              endedBy: row.endedBy,
              endedAt: row.endedAt,
            },
          ]
        : []
    );

  return { watching, pending, ended };
}

/** Narrow an end cause to one the chat shows a line for. */
function isEndWithALine(by: string | null): by is EndedWatch['endedBy'] {
  return (ENDS_WITH_A_LINE as readonly (string | null)[]).includes(by);
}

/**
 * The mini app behind each watcher fence a chat received, by the fence's
 * nonce (§8.4): a nonce counts only when a fire of a registration of THIS chat
 * carries it, so typed text that looks like a wake stays plain text.
 *
 * @param db - The machine store.
 * @param chatKeys - Every key the chat answers to.
 * @param nonces - The nonces found in a message.
 * @returns Each matched nonce's mini app id.
 */
export function wakeAppsByNonce(
  db: Db,
  chatKeys: readonly string[],
  nonces: readonly string[]
): Map<string, string> {
  if (chatKeys.length === 0 || nonces.length === 0) return new Map();
  const rows = db
    .select({ nonce: wakeFires.fenceNonce, extensionId: wakeRegistrations.extensionId })
    .from(wakeFires)
    .innerJoin(wakeRegistrations, eq(wakeFires.registrationId, wakeRegistrations.id))
    .where(
      and(
        inArray(wakeRegistrations.sessionId, [...chatKeys]),
        inArray(wakeFires.fenceNonce, [...nonces])
      )
    )
    .all();
  return new Map(rows.map((row) => [row.nonce, row.extensionId]));
}

/**
 * The view's reads over the run record: a run waits while it is `queued`, and
 * a mini app with no lookup counts as not installed.
 *
 * @param runs - The run record's store.
 * @param now - The clock, epoch ms.
 * @param appOf - The mini apps, when the server wired them.
 */
export function wakeViewDeps(
  runs: { get(runId: string): { status: string } | undefined },
  now: () => number,
  appOf?: WakeViewDeps['appOf']
): WakeViewDeps {
  return {
    appOf: appOf ?? (() => undefined),
    runWaits: (runId) => runs.get(runId)?.status === 'queued',
    now,
  };
}

/** What people see of watches, as the run record hands it out. */
export interface WakeView extends WakeViewDeps {
  /** A chat's canonical key, from any id it answers to. */
  keyOf: (sessionId: string) => string;
  /** A chat's watches, by its canonical key. */
  chat: (chatKey: string) => ChatWakes;
  /** The mini app behind each matched fence nonce of a chat ({@link wakeAppsByNonce}). */
  appsByNonce: (chatKeys: readonly string[], nonces: readonly string[]) => Map<string, string>;
}
