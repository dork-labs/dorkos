/** Synchronous runtime binding with current durable birth and required-identity checks. */
import { and, eq, isNull, sessionMetadata, type Db, type DbTransaction } from '@dorkos/db';
import {
  assertPersonDraftSource,
  readDraftSource,
  type PersonDraftWitness,
  type PersonChatBinding,
} from './person-draft-settings.js';
import { reservedChats } from '../../../lib/session-start/reserved-chats.js';
import { RequiredSessionIdentityError } from '../../../lib/replay/required-session-identity-error.js';
import { chatBirthSources, requiredLaunchIn } from '@dorkos/shared/turn-start-hooks';
import type { TurnOrigin } from '../../session/origin/turn-origin.js';
import {
  assertFreshSessionBirthKey,
  snapshotSessionBirth,
  withBindingBirthWrite,
  SessionBirthWriteError,
  type SessionBirthWriteContext,
} from './session-birth-write.js';
import {
  keepRecordedAgent,
  fillNullsWith,
  launchColumns,
  type SettingsUpdate,
} from './session-metadata-columns.js';
import type { ExtensionStartBindingBirth } from './extension-start/receipt.js';
import { reportChatOpened } from '../../../lib/telemetry-events/product-events.js';

/** Compare only the origin and owner facts the actual source describes. */
export function assertBindingSource(
  runtime: string,
  origin: TurnOrigin,
  agentPath: string | undefined,
  birth: SessionBirthWriteContext | undefined
): void {
  if (!birth) return;
  if (birth.kind === 'required-recovery') {
    if (origin.kind !== 'room' || agentPath !== birth.agentPath)
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'todo-turn') {
    if (
      origin.kind !== 'chat-message' ||
      runtime !== birth.runtime ||
      agentPath !== birth.agentPath
    )
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'task-run') {
    if (origin.kind !== 'schedule' || runtime !== birth.runtime)
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'heartbeat') {
    if (origin.kind !== 'heartbeat' || runtime !== birth.runtime || agentPath !== birth.agentPath)
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'agent-send') {
    if (origin.kind !== 'extension-message' || agentPath !== birth.agentPath)
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'person-location' || birth.kind === 'person-agent') {
    if (
      (origin.kind !== 'interactive' && origin.kind !== 'session-relay') ||
      (birth.kind === 'person-agent' && agentPath !== birth.recordedRegisteredPath)
    )
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'computer-mint') {
    if (runtime !== 'computer-local' || origin.kind !== 'interactive' || agentPath !== birth.anchor)
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'room-seat') {
    const expectedOrigin =
      birth.delivery === 'person-http' ? 'interactive' : birth.directTodo ? 'chat-message' : 'room';
    if (origin.kind !== expectedOrigin || agentPath !== birth.agentPath)
      throw new SessionBirthWriteError('source');
  } else if (birth.kind === 'continuation-link') {
    if (Boolean(birth.movedRoomRunIsCurrent) !== (origin.kind === 'room'))
      throw new SessionBirthWriteError('source');
  } else if (
    birth.kind !== 'chat-message' ||
    origin.kind !== 'chat-message' ||
    (birth.targetAgent && agentPath !== birth.targetAgent.path)
  ) {
    throw new SessionBirthWriteError('source');
  }
}

/** First-write transaction port for the owner of a genuinely new Relay chat. */
export interface RelayBindingBirth {
  readonly kind: 'relay-binding';
  /** A fresh UUID owned by the current route alone, with no sticky session key. */
  readonly stateless?: boolean;
  commitOwner(
    tx: DbTransaction,
    identity: { sessionId: string; runtime: string; agentPath?: string }
  ): void;
  publish(): void;
}

/**
 * A fresh UUID owned by a notification. The subscription owner checks the
 * leased source and seed against the new row before keeping it in this write.
 */
export interface SubscriptionBindingBirth {
  readonly kind: 'connector-event';
  readonly sessionId: string;
  readonly runtime: string;
  readonly agentPath: string;
  keepChat(tx: DbTransaction): boolean;
}

/** Supplied only by dispatch after it adopted the computer's exact reserved slot. */
interface PreparedSpinOffBinding {
  kind: 'prepared-spin-off';
  attemptId: string;
  current(): boolean;
}

/** Birth evidence from an admitted owner at the runtime metadata write. */
export type BindingBirth =
  | SessionBirthWriteContext
  | RelayBindingBirth
  | SubscriptionBindingBirth
  | ExtensionStartBindingBirth
  | PreparedSpinOffBinding;

/** Copy first-write facts while preserving synchronous transaction ports. */
export function snapshotBindingBirth(birth: BindingBirth | undefined) {
  if (birth?.kind === 'relay-binding') return birth;
  if (
    birth?.kind === 'connector-event' ||
    birth?.kind === 'extension-start' ||
    birth?.kind === 'prepared-spin-off'
  )
    return { ...birth };
  return snapshotSessionBirth(birth);
}

/** Seeds are prepared by the registry before SQL; the transaction retains the original INSERT/CLAIM. */
export function bindSessionWrite(
  db: Db,
  sessionId: string,
  runtime: string,
  origin: TurnOrigin,
  agentPath: string | undefined,
  seed: Partial<typeof sessionMetadata.$inferInsert>,
  claimMode: SettingsUpdate,
  expectedRequiredId: string | undefined,
  context: BindingBirth | undefined,
  draft?: PersonDraftWitness
): boolean {
  const bound = writeBinding(
    'local',
    db,
    sessionId,
    runtime,
    origin,
    agentPath,
    seed,
    claimMode,
    expectedRequiredId,
    context,
    draft
  );
  if (context?.kind === 'relay-binding') context.publish();
  // Every path that starts a chat binds it here, once (DOR-5002).
  if (bound) reportChatOpened(origin);
  return bound;
}

/**
 * Bind a person's forwarded chat inside the home's run transaction. The
 * forwarding row has no local defaults. The computer owns its launch settings.
 * A later binding failure can still roll this back, so publish nothing here.
 */
export function bindForwardedPersonChat(
  db: Db,
  sessionId: string,
  runtime: string,
  agentPath: string,
  source: PersonChatBinding
): boolean {
  return writeBinding(
    'forwarded',
    db,
    sessionId,
    runtime,
    { kind: 'interactive' },
    agentPath,
    {},
    {},
    undefined,
    'birth' in source ? source.birth : undefined,
    'draft' in source ? source.draft : undefined
  );
}

function writeBinding(
  placement: 'local' | 'forwarded',
  db: Db,
  sessionId: string,
  runtime: string,
  origin: TurnOrigin,
  agentPath: string | undefined,
  seed: Partial<typeof sessionMetadata.$inferInsert>,
  claimMode: SettingsUpdate,
  expectedRequiredId: string | undefined,
  context: BindingBirth | undefined,
  draft?: PersonDraftWitness
): boolean {
  const fresh = context?.kind === 'relay-binding' || context?.kind === 'connector-event';
  const extensionStart = context?.kind === 'extension-start' ? context : undefined;
  const ownsFirstInsert = fresh || context?.kind === 'extension-start';
  const birth = ownsFirstInsert || context?.kind === 'prepared-spin-off' ? undefined : context;
  assertBindingSource(runtime, origin, agentPath, birth);
  if (fresh && (origin.kind !== context.kind || !agentPath || draft))
    throw new SessionBirthWriteError('source');
  if (
    context?.kind === 'connector-event' &&
    (context.sessionId !== sessionId ||
      context.runtime !== runtime ||
      context.agentPath !== agentPath)
  )
    throw new SessionBirthWriteError('source');
  if (
    extensionStart &&
    (origin.kind !== 'extension-start' || extensionStart.sessionId !== sessionId || draft)
  )
    throw new SessionBirthWriteError('source');
  if (birth?.kind === 'computer-mint' && expectedRequiredId !== undefined)
    throw new SessionBirthWriteError('metadata');
  const bound = withBindingBirthWrite(db, sessionId, birth, (tx, insertBirth) => {
    const reservation = reservedChats(tx, [sessionId]).get(sessionId);
    if (context?.kind === 'prepared-spin-off') {
      if (
        origin.kind !== 'agent-launch' ||
        draft ||
        reservation?.attemptId !== context.attemptId ||
        reservation.ownerAgentPath !== agentPath ||
        !context.current()
      )
        throw new SessionBirthWriteError('source');
    } else if (reservation) throw new SessionBirthWriteError('source');
    const storedDraft = readDraftSource(tx, sessionId);
    if (draft) {
      if (
        birth ||
        origin.kind !== 'interactive' ||
        !storedDraft ||
        (draft.sourceKind === 'person-agent' && agentPath !== draft.sourcePath)
      )
        throw new SessionBirthWriteError('source');
      assertPersonDraftSource(tx, sessionId, draft);
      const pending = tx
        .select({ agentPath: sessionMetadata.agentPath })
        .from(sessionMetadata)
        .where(
          and(
            eq(sessionMetadata.sessionId, sessionId),
            isNull(sessionMetadata.runtime),
            eq(sessionMetadata.modelLaunchState, 'pending-v1')
          )
        )
        .get();
      if (
        !pending ||
        (draft.sourceKind === 'person-agent' &&
          pending.agentPath !== null &&
          pending.agentPath !== draft.sourcePath)
      )
        throw new SessionBirthWriteError('metadata');
    } else if (storedDraft) {
      throw new SessionBirthWriteError('context');
    }
    const currentRequired = requiredLaunchIn(tx, sessionId);
    if (
      currentRequired?.id !== expectedRequiredId ||
      (currentRequired && currentRequired.destinationSessionId !== sessionId)
    )
      throw new RequiredSessionIdentityError('Recovery identity changed before binding.');
    if (currentRequired && currentRequired.runtime !== runtime)
      throw new Error('Recovery runtime cannot change.');
    if (ownsFirstInsert) {
      const prior = tx
        .select({ sessionId: sessionMetadata.sessionId })
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, sessionId))
        .get();
      if (prior || currentRequired) throw new SessionBirthWriteError('metadata');
      if (fresh && context.kind === 'relay-binding') {
        context.commitOwner(tx, { sessionId, runtime, agentPath });
        if (context.stateless) assertFreshSessionBirthKey(tx, sessionId);
      } else {
        assertFreshSessionBirthKey(tx, sessionId);
      }
    }
    const result = tx
      .insert(sessionMetadata)
      .values({
        sessionId,
        runtime,
        agentPath: agentPath ?? null,
        // What started it, server-held and never overwritten: the fact that
        // decides whether a limited session may carry its work to another
        // account (spec `claude-account-fleet` D9).
        ...launchColumns(origin),
        createdAt: new Date().toISOString(),
        ...seed,
        ...insertBirth,
        ...(ownsFirstInsert ? { modelLaunchState: 'pending-v1' as const } : {}),
      })
      .onConflictDoUpdate({
        target: sessionMetadata.sessionId,
        set: {
          runtime,
          // The binding write is what establishes identity, so the agent it
          // names is the session's — but only when it names one, so a caller
          // with no agent never erases a path some other write knew. And only
          // into an empty column: a recorded agent never changes once recorded,
          // not even by the claim (DOR-3706, R3).
          ...keepRecordedAgent(agentPath),
          ...fillNullsWith(seed),
          // The claim names what started the session only when nothing has yet.
          ...launchColumns(origin, 'claim'),
          // **The UPDATE branch is a CLAIM, and not every origin may seed one.**
          // This row already exists: something created it before the session
          // started, which for a person is their own pre-launch settings change
          // and for a room is evidence the conversation is not new. So an
          // insert-only origin hands nothing down here, and the stored mode is
          // left to stand or fall on its own (`configured-stop-on-insert` in
          // {@link permissionSeedForOrigin}, DOR-2105 review). The INSERT branch
          // above is unaffected: a row this call mints is new by definition.
          ...claimMode,
        },
        // The whole guard: claim a row nobody has bound, never re-bind one.
        setWhere: isNull(sessionMetadata.runtime),
      })
      .run();
    if ((ownsFirstInsert || reservation) && result.changes !== 1)
      throw new SessionBirthWriteError('write');
    if (context?.kind === 'connector-event' && context.keepChat(tx) !== true)
      throw new SessionBirthWriteError('source');
    if (extensionStart && !extensionStart.consume(tx)) throw new SessionBirthWriteError('source');
    // better-sqlite3 RunResult: `changes` is the number of rows actually written
    // — 1 for a fresh insert, 1 for a claim, and 0 when `setWhere` refused an
    // already-bound row. That is exactly "this call bound the session".
    if (draft) {
      // The pending draft already matched in this transaction. A missed
      // forwarding write must retry the queued message, not cancel it as stale.
      if (result.changes !== 1)
        throw new SessionBirthWriteError(placement === 'forwarded' ? 'write' : 'metadata');
      assertPersonDraftSource(tx, sessionId, draft);
      const retired = chatBirthSources<DbTransaction>().retireDraftSource(tx, sessionId);
      if (retired !== 1) throw new SessionBirthWriteError('write');
    }
    return result.changes > 0;
  });
  return bound;
}
