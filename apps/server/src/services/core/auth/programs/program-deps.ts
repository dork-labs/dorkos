/**
 * The programs' deps as boot builds them (DOR-5313): the database, the
 * command line's saved key, the install owner and keys made through Better
 * Auth's server API. Building them runs the boot sweep, looks at the
 * owner's notices about programs and installs what every chat door reads of a
 * key's reach.
 *
 * @module services/core/auth/programs/program-deps
 */
import type { Db } from '@dorkos/db';

import { logger } from '../../../../lib/logger.js';
import {
  installProgramReach,
  programReachStoreFor,
} from '../../../../lib/program-reach/program-reach.js';
import { getAuth } from '../index.js';
import type { RecordAuditInput } from '../../../record/audit/audit-trail.js';
import { syncCarriedOverNotice, type ProgramsNoticePort } from './carried-over-notice.js';
import { syncFilesNotice, tellOwnChatsFiles, type FilesNoticePort } from './files-notice.js';
import type { ProgramDeps } from './program-capabilities.js';
import { noOwnerRefusal } from './program-refusals.js';
import { deleteProgram, sweepOrphanedPrograms } from './program-store.js';
import { createSavedKeyRef } from './saved-key.js';

/**
 * The programs' deps, as boot builds them: the database, the saved key read at
 * once, the owner from the reader boot holds and keys made through Better
 * Auth's server API. Building them also runs the boot sweep (rows whose key
 * is gone) and raises or closes the owner's notices, which every change to a
 * level, reach or files, and every revoke, looks at again.
 *
 * @param db - The server's database.
 * @param dorkHome - The data folder, where the CLI saves its key.
 * @param audit - Records an audit event in the request's scope; `recordAudit` at boot.
 * @param ownerAccountId - The owner's account id reader boot already holds, or `null` before one exists.
 * @param notices - The notification service's half of the owner's notices.
 * @param lastRemoteUse - When a remote tool last used a key, from the audit trail (DOR-4206).
 */
export function programDepsFor(
  db: Db,
  dorkHome: string,
  audit: (input: RecordAuditInput) => void,
  ownerAccountId: () => string | null,
  notices: { carriedOver: ProgramsNoticePort; files: FilesNoticePort },
  lastRemoteUse: (keyId: string) => string | null = () => null
): { programDeps: ProgramDeps } {
  const savedKey = createSavedKeyRef(db, dorkHome);
  // Every chat door reads a key's reach, level and seats from here (DOR-5325).
  installProgramReach(
    programReachStoreFor(
      db,
      () => savedKey.idNow(),
      () => savedKey.id()
    )
  );
  const swept = sweepOrphanedPrograms(db);
  if (swept > 0) logger.info('[Programs] Removed settings left by deleted keys', { count: swept });
  const owner = () => ownerAccountId() ?? undefined;
  const couldNotLook = (err: unknown) =>
    logger.warn('[Programs] Could not check what to tell the owner about programs', {
      reason: err instanceof Error ? err.name : 'unknown',
    });
  const look = (sync: () => unknown) => {
    try {
      sync();
    } catch (err) {
      couldNotLook(err);
    }
  };
  const lookAtCarriedOver = () => syncCarriedOverNotice(db, owner(), notices.carriedOver);
  const lookAtFiles = () => syncFilesNotice(db, owner(), savedKey.idNow(), notices.files.allChats);
  look(lookAtCarriedOver);
  // The files notices leave the saved key out, so they wait until it is known.
  void savedKey
    .refresh()
    .then(() => {
      look(lookAtFiles);
      return tellOwnChatsFiles(db, owner(), savedKey.idNow(), notices.files);
    })
    .catch(couldNotLook);
  return {
    programDeps: {
      db,
      savedKey,
      ownerId: owner,
      createKey: async (ownerId, name) => {
        const auth = getAuth();
        if (!auth) throw noOwnerRefusal();
        const created = await auth.api.createApiKey({ body: { userId: ownerId, name } });
        return { id: created.id, key: created.key };
      },
      removeKey: (keyId) => deleteProgram(db, keyId),
      audit,
      onChange: () => {
        look(lookAtCarriedOver);
        look(lookAtFiles);
      },
      lastRemoteUse,
    },
  };
}
