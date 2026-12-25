/**
 * Canonical settings/native rekey with atomic recovery identity preservation.
 *
 * A required rekey checks and moves the computer's own rows here, and reports
 * one `chat_rekeyed` record inside the same transaction; the space side checks
 * and moves its own rows (spec `computer-side-starts-alone` §5.5, step C13).
 *
 * It names only computer tables (§6, E5). The space rows a rekey must check or
 * move (a room seat's launch requirement, a room seat, a person draft's saved
 * source) are read and moved through the hooks the rooms side hands in
 * (`@dorkos/shared/turn-start-hooks`), inside this same transaction; nothing
 * handed in throws, so a rekey never reads "free" for a row it could not see.
 */
import {
  chatLinks,
  eq,
  inArray,
  sessionBirthAllocations,
  sessionMetadata,
  sessionNativeBindings,
  sessionContext,
  sessionEvents,
  sessionLimits,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { RequiredSessionIdentityError } from '../../../lib/replay/required-session-identity-error.js';
import { SessionLimitStore } from '../fleet/session-limit-store.js';
import { chatRekeySettled, reportRequiredChatRekey } from '../origin/rekey-moves.js';
import {
  chatBirthSources,
  rekeyRequiredLaunchIn,
  requiredLaunchIn,
  roomHoldsSessionIn,
} from '@dorkos/shared/turn-start-hooks';
import { mergedSessionRow } from '../../core/runtime-seam/session-metadata-columns.js';
// Loads the rooms store so it hands in its reads wherever the runtime registry loads, tests
// included. The last crossing here; it goes when the computer entry composes the hooks (C23c).
import '../../rooms/reseat/required-launch-store.js';
type Metadata = typeof sessionMetadata.$inferSelect;

/** The notification source can carry its own saved destination inside a native rekey. */
export type NotificationChatRekey = (
  tx: DbTransaction,
  from: string,
  to: string,
  assertDestinationUnowned: (hasKeptChat: boolean) => void
) => void;

/** An alias may carry existing metadata, never claim someone else's outstanding birth. */
export function assertNoOutstandingRekeyBirth(
  db: Db | DbTransaction,
  from: string,
  to: string
): void {
  const allocation = db
    .select({ sessionId: sessionBirthAllocations.sessionId })
    .from(sessionBirthAllocations)
    .where(inArray(sessionBirthAllocations.sessionId, [from, to]))
    .get();
  if (allocation)
    throw new RequiredSessionIdentityError('Canonical rekey has an unconsumed birth allocation.');
  // A person draft's saved source is the space's row: read through the space's own reads.
  const drafts = chatBirthSources<Db | DbTransaction>();
  if (drafts.draftSource(db, from) || drafts.draftSource(db, to))
    throw new RequiredSessionIdentityError('A saved-folder draft must bind before rekeying.');
}

/** Complete a notification's metadata transaction before any best-effort sidecar moves. */
export function rekeyNotificationChatMetadata(
  db: Db,
  rekey: {
    from: string;
    to: string;
    source: Metadata | undefined;
    destination: Metadata | undefined;
  },
  move: NotificationChatRekey | undefined,
  ownsProducer: () => boolean
): boolean {
  const { from, to, source, destination } = rekey;
  if (
    !move ||
    source?.launchOrigin !== 'connector-event' ||
    source.modelLaunchState === null ||
    source.requiredLaunchId ||
    destination?.requiredLaunchId
  )
    return false;
  writeSessionRekey(db, from, to, source, destination, { move, ownsProducer });
  return true;
}

/** Move settings and native rows without silently merging a recovery billing conflict. */
export function rekeySessionMetadata(
  db: Db | DbTransaction,
  from: string,
  to: string,
  source: Metadata,
  destination: Metadata | undefined
): void {
  writeSessionRekey(db, from, to, source, destination);
}

function writeSessionRekey(
  db: Db | DbTransaction,
  from: string,
  to: string,
  source: Metadata,
  destination: Metadata | undefined,
  notification?: { move: NotificationChatRekey; ownsProducer: () => boolean }
): void {
  db.transaction((tx) => {
    assertNoOutstandingRekeyBirth(tx, from, to);
    const requiredSource = requiredLaunchIn(tx, from);
    const requiredDestination = requiredLaunchIn(tx, to);
    if (
      (requiredDestination && requiredSource?.id !== requiredDestination.id) ||
      (requiredSource && destination?.runtime && destination.runtime !== requiredSource.runtime)
    ) {
      throw new Error('Recovery alias requirements conflict.');
    }
    const canonicalLifecycle = requiredSource
      ? (tx
          .select({ state: sessionMetadata.modelLaunchState })
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, requiredSource.destinationSessionId))
          .get()?.state ?? null)
      : source.modelLaunchState;
    const native = tx
      .select()
      .from(sessionNativeBindings)
      .where(eq(sessionNativeBindings.sessionId, from))
      .get();
    const nativeTarget = tx
      .select()
      .from(sessionNativeBindings)
      .where(eq(sessionNativeBindings.sessionId, to))
      .get();
    if (
      requiredSource &&
      nativeTarget &&
      (nativeTarget.runtime !== requiredSource.runtime ||
        nativeTarget.account !== requiredSource.root)
    ) {
      throw new Error('Recovery alias account conflicts.');
    }
    if (notification && !requiredSource) {
      notification.move(tx, from, to, (hasKeptChat) => {
        if (
          hasKeptChat ||
          !notification.ownsProducer() ||
          destination ||
          nativeTarget ||
          roomHoldsSessionIn(tx, to) ||
          tx.select().from(chatLinks).where(eq(chatLinks.toSessionId, to)).get() ||
          tx.select().from(sessionEvents).where(eq(sessionEvents.sessionId, to)).get()
        ) {
          throw new RequiredSessionIdentityError(
            'Notification destination is independently occupied.'
          );
        }
      });
    }
    if (native) {
      tx.insert(sessionNativeBindings)
        .values({ ...native, sessionId: to })
        .onConflictDoNothing({ target: sessionNativeBindings.sessionId })
        .run();
      tx.delete(sessionNativeBindings).where(eq(sessionNativeBindings.sessionId, from)).run();
    }
    tx.delete(sessionMetadata).where(eq(sessionMetadata.sessionId, from)).run();
    if (!destination)
      tx.insert(sessionMetadata)
        .values({ ...source, sessionId: to, modelLaunchState: canonicalLifecycle })
        .run();
    else
      tx.update(sessionMetadata)
        .set({
          // The holds join as on any canonical rename (DOR-4593): a rename never loosens a chat.
          ...mergedSessionRow(destination, source),
          requiredLaunchId: destination.requiredLaunchId ?? source.requiredLaunchId,
        })
        .where(eq(sessionMetadata.sessionId, to))
        .run();
    if (requiredSource) {
      // Old-id sends retain the same restriction after canonicalization.
      tx.insert(sessionMetadata)
        .values({
          ...source,
          sessionId: from,
          runtime: null,
          requiredLaunchId: requiredSource.id,
          modelLaunchState: null,
        })
        .run();
      rekeyRequiredLaunchIn(tx, from, to);
    }
  });
}

/**
 * One required owner; unknown storage responsibility never means optional loss.
 * The space side's moves join this transaction, and the space hears them only
 * once it commits.
 */
export function rekeyRequiredSessionIdentity(
  db: Db,
  from: string,
  to: string,
  liveOwner?: () => boolean
): boolean {
  const settled = chatRekeySettled();
  try {
    const rekeyed = db.transaction(
      (tx) => {
        const required = requiredLaunchIn(tx, from);
        const requiredTarget = requiredLaunchIn(tx, to);
        if (!required && !requiredTarget) {
          const endpoints = tx
            .select({ source: sessionBirthAllocations.internalSource })
            .from(sessionBirthAllocations)
            .where(inArray(sessionBirthAllocations.sessionId, [from, to]))
            .all();
          if (
            endpoints.some(
              ({ source }) => source?.kind === 'server-mint' && source.owner === 'carry-over'
            )
          )
            assertNoOutstandingRekeyBirth(tx, from, to);
          return false;
        }
        if (!required || (requiredTarget && requiredTarget.id !== required.id))
          throw new Error('Recovery alias requirements conflict.');
        // Pure synchronous observation of existing live owners, never a memory commit.
        if (liveOwner && !liveOwner())
          throw new Error('Recovery live identity is independently occupied.');
        const source = tx
          .select()
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, from))
          .get();
        const destination = tx
          .select()
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, to))
          .get();
        if (!source) throw new Error('Recovery source metadata is missing.');
        const nativeSource = tx
          .select()
          .from(sessionNativeBindings)
          .where(eq(sessionNativeBindings.sessionId, from))
          .get();
        if (
          nativeSource &&
          (nativeSource.runtime !== required.runtime || nativeSource.account !== required.root)
        )
          throw new Error('Recovery source native identity conflicts.');
        const ownedAlias =
          requiredTarget?.id === required.id && required.destinationSessionId === to;
        if (
          !ownedAlias &&
          (destination ||
            tx
              .select()
              .from(sessionNativeBindings)
              .where(eq(sessionNativeBindings.sessionId, to))
              .get() ||
            tx.select().from(sessionEvents).where(eq(sessionEvents.sessionId, to)).get() ||
            tx.select().from(sessionContext).where(eq(sessionContext.sessionId, to)).get() ||
            tx.select().from(sessionLimits).where(eq(sessionLimits.sessionId, to)).get())
        )
          throw new Error('Recovery destination is independently occupied.');
        // The space side checks and moves its own rows, deciding the alias from its own
        // data, inside this transaction; a refusal throws and rolls everything back. It
        // reads the launch requirement before the metadata move re-keys it.
        reportRequiredChatRekey(from, to, required.runtime);
        rekeySessionMetadata(tx, from, to, source, destination);
        new SessionLimitStore(db).rekeyWithin(tx, from, to);
        moveSessionContextWithin(tx, from, to);
        return true;
      },
      { behavior: 'immediate' }
    );
    settled?.committed(db.$client);
    return rekeyed;
  } catch (error) {
    settled?.abandoned(db.$client);
    if (error instanceof RequiredSessionIdentityError) throw error;
    throw new RequiredSessionIdentityError(error);
  }
}

/** Optional context move uses the same implementation on its own transaction. */
export function moveSessionContext(db: Db, from: string, to: string): void {
  db.transaction((tx) => moveSessionContextWithin(tx, from, to));
}
function moveSessionContextWithin(tx: DbTransaction, from: string, to: string): void {
  const source = tx.select().from(sessionContext).where(eq(sessionContext.sessionId, from)).get();
  if (!source) return;
  const destination = tx
    .select()
    .from(sessionContext)
    .where(eq(sessionContext.sessionId, to))
    .get();
  tx.delete(sessionContext).where(eq(sessionContext.sessionId, from)).run();
  if (destination && destination.observedAt >= source.observedAt) return;
  tx.insert(sessionContext)
    .values({ ...source, sessionId: to })
    .onConflictDoUpdate({
      target: sessionContext.sessionId,
      set: {
        contextTokens: source.contextTokens,
        contextMaxTokens: source.contextMaxTokens,
        observedAt: source.observedAt,
      },
    })
    .run();
}
