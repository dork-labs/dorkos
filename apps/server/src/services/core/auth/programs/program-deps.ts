/**
 * The programs' deps as boot builds them (DOR-5313): the database, the
 * command line's saved key, the install owner and keys made through Better
 * Auth's server API. Building them runs the boot sweep, looks at the
 * owner's carried-over notice and installs what every chat door reads of a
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
import { syncCarriedOverNotice, type CarriedOverNoticePort } from './carried-over-notice.js';
import type { ProgramDeps } from './program-capabilities.js';
import { noOwnerRefusal } from './program-refusals.js';
import { deleteProgram, sweepOrphanedPrograms } from './program-store.js';
import { createSavedKeyRef } from './saved-key.js';

/**
 * The programs' deps, as boot builds them: the database, the saved key read at
 * once, the owner from the reader boot holds and keys made through Better
 * Auth's server API. Building them also runs the boot sweep (rows whose key
 * is gone) and raises or closes the owner's carried-over notice, which every
 * reach change or revoke looks at again.
 *
 * @param db - The server's database.
 * @param dorkHome - The data folder, where the CLI saves its key.
 * @param audit - Records an audit event in the request's scope; `recordAudit` at boot.
 * @param ownerAccountId - The owner's account id reader boot already holds, or `null` before one exists.
 * @param notice - The notification service's half of the carried-over notice.
 * @param lastRemoteUse - When a remote tool last used a key, from the audit trail (DOR-4206).
 */
export function programDepsFor(
  db: Db,
  dorkHome: string,
  audit: (input: RecordAuditInput) => void,
  ownerAccountId: () => string | null,
  notice: CarriedOverNoticePort,
  lastRemoteUse: (keyId: string) => string | null = () => null
): { programDeps: ProgramDeps } {
  const savedKey = createSavedKeyRef(db, dorkHome);
  void savedKey.refresh();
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
  const look = () => {
    try {
      syncCarriedOverNotice(db, ownerAccountId() ?? undefined, notice);
    } catch (err) {
      logger.warn('[Programs] Could not check for carried-over programs', {
        reason: err instanceof Error ? err.name : 'unknown',
      });
    }
  };
  look();
  return {
    programDeps: {
      db,
      savedKey,
      ownerId: () => ownerAccountId() ?? undefined,
      createKey: async (ownerId, name) => {
        const auth = getAuth();
        if (!auth) throw noOwnerRefusal();
        const created = await auth.api.createApiKey({ body: { userId: ownerId, name } });
        return { id: created.id, key: created.key };
      },
      removeKey: (keyId) => deleteProgram(db, keyId),
      audit,
      onChange: look,
      lastRemoteUse,
    },
  };
}
