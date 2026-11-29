/**
 * The programs' deps as boot builds them (DOR-5313): the database, the
 * command line's saved key, the install owner and keys made through Better
 * Auth's server API. Building them runs the boot sweep and says the owner's
 * notice about carried-over programs.
 *
 * @module services/core/auth/programs/program-deps
 */
import type { Db } from '@dorkos/db';

import { logger } from '../../../../lib/logger.js';
import { getAuth } from '../index.js';
import type { RecordAuditInput } from '../../../audit/audit-trail.js';
import type { ProgramCarriedOverPayloads } from '../../../notifications/emitters/program-carried-over.js';
import { sayCarriedOverPrograms } from './carried-over-notice.js';
import type { ProgramDeps } from './program-capabilities.js';
import { noOwnerRefusal } from './program-refusals.js';
import { sweepOrphanedPrograms } from './program-store.js';
import { createSavedKeyRef } from './saved-key.js';

/**
 * The programs' deps, as boot builds them: the database, the saved key read at
 * once, the owner from the auth store and keys made through Better Auth's
 * server API. Building them also runs the boot sweep (rows whose key is gone)
 * and says the owner's notice about carried-over programs, which every reach
 * change or revoke says again.
 *
 * @param db - The server's database.
 * @param dorkHome - The data folder, where the CLI saves its key.
 * @param say - Raises the carried-over notice; the notification service at boot.
 * @param audit - Records an audit event in the request's scope; `recordAudit` at boot.
 * @param ownerAccountId - The owner's account id reader boot already holds, or `null` before one exists.
 */
export function programDepsFor(
  db: Db,
  dorkHome: string,
  say: (payload: ProgramCarriedOverPayloads['program.carried_over']) => void,
  audit: (input: RecordAuditInput) => void,
  ownerAccountId: () => string | null
): { programDeps: ProgramDeps } {
  const savedKey = createSavedKeyRef(db, dorkHome);
  void savedKey.refresh();
  const swept = sweepOrphanedPrograms(db);
  if (swept > 0) logger.info('[Programs] Removed settings left by deleted keys', { count: swept });
  const tell = () => {
    try {
      sayCarriedOverPrograms(db, say);
    } catch (err) {
      logger.warn('[Programs] Could not check for carried-over programs', {
        reason: err instanceof Error ? err.name : 'unknown',
      });
    }
  };
  tell();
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
      audit,
      onReachChange: tell,
    },
  };
}
