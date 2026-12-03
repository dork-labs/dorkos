/** Explicit settings writes and their optional scoped synchronous publication edge. */
import { sessionMetadata, type Db, type DbTransaction } from '@dorkos/db';
import type { SessionSettings } from '@dorkos/shared/types';
import { readDraftSource, updatePersonDraftSettings } from './person-draft-settings.js';
import { pickSettings } from './session-metadata-columns.js';
import { PreparedSettingsWriteError, preparedSettingsWrite } from './prepared-settings-write.js';
import { withSessionBirthWrite, type SessionBirthWriteContext } from './session-birth-write.js';

function upsertSettings(
  tx: DbTransaction,
  sessionId: string,
  patch: ReturnType<typeof pickSettings>,
  birth: { readonly modelLaunchState?: 'pending-v1' }
) {
  if (readDraftSource(tx, sessionId)) throw new PreparedSettingsWriteError();
  return tx
    .insert(sessionMetadata)
    .values({
      sessionId,
      // The first turn, rather than its saved settings, binds the runtime.
      runtime: null,
      createdAt: new Date().toISOString(),
      ...patch,
      ...birth,
    })
    .onConflictDoUpdate({ target: sessionMetadata.sessionId, set: patch })
    .run();
}

/** Write the settings the owner carried into a fresh destination under its link transaction. */
export function writeContinuationSettings(
  tx: DbTransaction,
  sessionId: string,
  settings: SessionSettings
): void {
  const patch = pickSettings(settings);
  if (Object.keys(patch).length === 0) return;
  upsertSettings(tx, sessionId, patch, { modelLaunchState: 'pending-v1' });
}

/** Persist the explicit patch, then publish a scoped owner only after its standalone commit. */
export function writeSessionSettings(
  db: Db,
  sessionId: string,
  settings: SessionSettings,
  birth?: SessionBirthWriteContext
): void {
  const patch = pickSettings(settings);
  if (Object.keys(patch).length === 0) return;
  const prepared = preparedSettingsWrite(sessionId, birth);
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
      // The person's chosen mode and its marker are one write while the seat is pending.
      if (roomSeatSettings && settings.permissionMode !== undefined)
        patch.permissionModeByPerson = true;
      withSessionBirthWrite(
        db,
        sessionId,
        source,
        (tx, insertBirth) => {
          prepared?.assertCurrent();
          const result = upsertSettings(tx, sessionId, patch, insertBirth);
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
