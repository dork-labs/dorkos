/** Explicit settings writes and their optional scoped synchronous publication edge. */
import { reservedChats } from '../../../lib/session-start/reserved-chats.js';
import { isDeepStrictEqual } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SessionUpdateResult } from '@dorkos/shared/agent-runtime';
import {
  chatLinks,
  eq,
  sessionLimits,
  sessionMetadata,
  type Db,
  type DbTransaction,
  type SessionLimitRow,
} from '@dorkos/db';
import type { MovedChatRecord } from '@dorkos/shared/merged-holds';
import { chatBirthSources } from '@dorkos/shared/turn-start-hooks';
import type { SessionSettings } from '@dorkos/shared/types';
import { readDraftSource, updatePersonDraftSettings } from './person-draft-settings.js';
import { pickSettings } from './session-metadata-columns.js';
import { PreparedSettingsWriteError, preparedSettingsWrite } from './prepared-settings-write.js';
import {
  assertFreshSessionBirthKey,
  carriedModeMark,
  everyIdOf,
  SessionBirthWriteError,
  withSessionBirthWrite,
  type SessionBirthWriteContext,
} from './session-birth-write.js';

const personModeUpdates = new AsyncLocalStorage<{ id: string; mode: string; pending: boolean }>();

/** Pair an admitted ordinary mode change with its exact write, before any live acknowledgement. */
export async function runPersonModeUpdate(
  id: string,
  mode: string,
  update: () => SessionUpdateResult | Promise<SessionUpdateResult>,
  noteWithoutStore: () => void
): Promise<SessionUpdateResult> {
  const scope = { id, mode, pending: true };
  try {
    const result = await personModeUpdates.run(scope, update);
    // An adapter without a settings port still reports whether it adopted the change.
    if (result.updated && scope.pending) noteWithoutStore();
    return result;
  } finally {
    scope.pending = false;
  }
}

/** A limit move owns a fresh UUID, but points the source at it only after launch. */
export interface LimitMoveBirth {
  kind: 'limit-move-birth';
  sessionId: string;
  source: Pick<SessionLimitRow, 'sessionId' | 'since' | 'accountId' | 'plan' | 'claimedBy'>;
  /**
   * What the new chat keeps of the old one's records, read in the transaction that writes its row.
   * Throws when they cannot be read, and then no row is kept.
   */
  records(): MovedChatRecord;
  /** See {@link ContinuedChat}. */
  fullCapped?: boolean;
  /** Inherit any starter on this same local database connection. */
  reserveStarter(discardPending: () => boolean): undefined;
}

/** The chat a new one continues. */
export interface ContinuedChat {
  sessionId: string;
  /**
   * It was at Full autonomy, which a move to another runtime starts lower (`capsFullAutonomy`). The
   * lower mode is the move's, not a person's choice, so the new chat follows its agent's level.
   */
  fullCapped?: boolean;
}

/** A room seat's fresh chat starts with the settings of the chat it replaces. */
export interface MovedSeatSettings {
  kind: 'moved-seat';
  /** The chat the seat held. */
  fromSessionId: string;
}

/** What a settings write knows about the chat it writes, beside the settings themselves. */
export type SettingsWriteSource = SessionBirthWriteContext | LimitMoveBirth | MovedSeatSettings;

/** Keep the old chat's connected-app choices, in the write that makes the chat continuing it. */
function keepConnectionChoices(tx: DbTransaction, from: string, to: string): void {
  chatBirthSources<DbTransaction>().carryConnectionChoices(tx, everyIdOf(from), to);
}

function writeSettingsRow(
  tx: DbTransaction,
  sessionId: string,
  patch: ReturnType<typeof pickSettings>,
  birth: { readonly modelLaunchState?: 'pending-v1' } & MovedChatRecord,
  conflict: 'update' | 'reject' = 'update'
) {
  if (reservedChats(tx, [sessionId]).has(sessionId) || readDraftSource(tx, sessionId))
    throw new PreparedSettingsWriteError();
  const insert = tx.insert(sessionMetadata).values({
    sessionId,
    // The first turn, rather than its saved settings, binds the runtime.
    runtime: null,
    createdAt: new Date().toISOString(),
    ...patch,
    ...birth,
  });
  if (conflict === 'reject') return insert.run();
  return insert.onConflictDoUpdate({ target: sessionMetadata.sessionId, set: patch }).run();
}

/**
 * Write the settings the owner carried into a fresh destination under its link transaction, with
 * the old chat's own connected-app choices.
 *
 * @param tx - The transaction that also writes the link.
 * @param sessionId - The new chat.
 * @param settings - The settings it starts with.
 * @param from - The chat it continues.
 */
export function writeContinuationSettings(
  tx: DbTransaction,
  sessionId: string,
  settings: SessionSettings,
  from: ContinuedChat
): void {
  keepConnectionChoices(tx, from.sessionId, sessionId);
  const patch = pickSettings(settings);
  if (Object.keys(patch).length === 0) return;
  const mark = from.fullCapped ? {} : carriedModeMark(tx, from.sessionId, patch.permissionMode);
  writeSettingsRow(tx, sessionId, { ...patch, ...mark }, { modelLaunchState: 'pending-v1' });
}

/** Write the settings a moved room seat's fresh chat starts with, and its connected-app choices. */
function writeMovedSeatSettings(
  db: Db,
  sessionId: string,
  patch: ReturnType<typeof pickSettings>,
  move: MovedSeatSettings
): void {
  if (Object.keys(patch).length === 0) {
    db.transaction((tx) => keepConnectionChoices(tx, move.fromSessionId, sessionId));
    return;
  }
  withSessionBirthWrite(db, sessionId, undefined, (tx, insertBirth) => {
    keepConnectionChoices(tx, move.fromSessionId, sessionId);
    const mark = carriedModeMark(tx, move.fromSessionId, patch.permissionMode);
    return writeSettingsRow(tx, sessionId, { ...patch, ...mark }, insertBirth);
  });
}

/** Only the unchanged insert can be taken back. Never follow a rekey or undo a later claim. */
function discardLimitMove(db: Db, inserted: typeof sessionMetadata.$inferSelect): boolean {
  const id = inserted.sessionId;
  try {
    return withSessionBirthWrite(db, id, undefined, (tx) => {
      assertFreshSessionBirthKey(tx, id);
      const current = tx
        .select()
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, id))
        .get();
      if (
        !isDeepStrictEqual(current, inserted) ||
        readDraftSource(tx, id) ||
        tx.select().from(chatLinks).where(eq(chatLinks.toSessionId, id)).get()
      )
        return false;
      chatBirthSources<DbTransaction>().dropConnectionChoices(tx, id);
      return (
        tx.delete(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).run().changes === 1
      );
    });
  } catch (error) {
    if (error instanceof SessionBirthWriteError) return false;
    throw error;
  }
}

/**
 * The successor has no durable link yet. Check the episode and write even an
 * empty carry now, before gathering the seed. The first turn still claims the
 * runtime and account-handoff origin. An existing destination is never claimed here.
 */
function writeLimitMoveSettings(
  db: Db,
  sessionId: string,
  patch: ReturnType<typeof pickSettings>,
  birth: LimitMoveBirth
): void {
  withSessionBirthWrite(db, sessionId, undefined, (tx) => {
    const { source } = birth;
    const episode = tx
      .select()
      .from(sessionLimits)
      .where(eq(sessionLimits.sessionId, source.sessionId))
      .get();
    if (
      sessionId !== birth.sessionId ||
      sessionId === source.sessionId ||
      !episode ||
      episode.since !== source.since ||
      episode.accountId !== source.accountId ||
      episode.plan !== source.plan ||
      episode.claimedBy !== source.claimedBy ||
      episode.state === 'moved'
    )
      throw new SessionBirthWriteError('source');
    assertFreshSessionBirthKey(tx, sessionId);
    if (
      tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get() ||
      tx.select().from(chatLinks).where(eq(chatLinks.toSessionId, sessionId)).get()
    )
      throw new SessionBirthWriteError('metadata');
    const result = writeSettingsRow(
      tx,
      sessionId,
      {
        ...patch,
        ...(birth.fullCapped ? {} : carriedModeMark(tx, source.sessionId, patch.permissionMode)),
      },
      { modelLaunchState: 'pending-v1', ...birth.records() },
      'reject'
    );
    if (result.changes !== 1) throw new SessionBirthWriteError('write');
    keepConnectionChoices(tx, source.sessionId, sessionId);
    const inserted = tx
      .select()
      .from(sessionMetadata)
      .where(eq(sessionMetadata.sessionId, sessionId))
      .get();
    if (!inserted || inserted.runtime !== null || inserted.modelLaunchState !== 'pending-v1')
      throw new SessionBirthWriteError('write');
    birth.reserveStarter(() => discardLimitMove(db, inserted));
  });
}

/** Persist the explicit patch, then publish a scoped owner only after its standalone commit. */
export function writeSessionSettings(
  db: Db,
  sessionId: string,
  settings: SessionSettings,
  birth?: SettingsWriteSource
): void {
  const patch = pickSettings(settings);
  if (birth?.kind === 'limit-move-birth')
    return writeLimitMoveSettings(db, sessionId, patch, birth);
  if (birth?.kind === 'moved-seat') return writeMovedSeatSettings(db, sessionId, patch, birth);
  if (Object.keys(patch).length === 0) return;
  const prepared = preparedSettingsWrite(sessionId, birth);
  // An admitted explicit mode and its stop marker survive publication failure together.
  if (prepared && settings.permissionMode !== undefined) patch.permissionModeByPerson = true;
  const changing = personModeUpdates.getStore();
  if (changing?.pending && changing.id === sessionId && changing.mode === settings.permissionMode) {
    changing.pending = false;
    patch.permissionModeByPerson = true;
  }
  try {
    // A nested savepoint is not a durable commit edge for local publication.
    if (prepared && db.$client.inTransaction) throw new PreparedSettingsWriteError();
    if (prepared && 'draft' in prepared.target) {
      updatePersonDraftSettings(
        db,
        sessionId,
        prepared.target.draft,
        patch,
        prepared.assertCurrent
      );
    } else {
      const source = prepared && 'birth' in prepared.target ? prepared.target.birth : birth;
      const roomSeatSettings = prepared !== undefined && source?.kind === 'room-seat';
      withSessionBirthWrite(
        db,
        sessionId,
        source,
        (tx, insertBirth) => {
          prepared?.assertCurrent();
          const result = writeSettingsRow(tx, sessionId, patch, insertBirth);
          if (roomSeatSettings) {
            if (result.changes !== 1) throw new PreparedSettingsWriteError();
            prepared.assertCurrent();
          }
          return result;
        },
        roomSeatSettings
          ? 'room-seat-settings'
          : source?.kind === 'chat-start'
            ? 'chat-start-settings'
            : undefined
      );
    }
    prepared?.committed();
  } catch (error) {
    prepared?.failed(error);
    throw error;
  }
}
