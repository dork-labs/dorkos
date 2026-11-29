/**
 * Hand the registry the owner's programs (DOR-5313), composed from the parts
 * boot already holds: the database, the data folder, the notification
 * service for the carried-over notice, the audit trail and the owner account
 * id reader the capability caller was handed (`routes/capability-caller.ts`).
 * A composition root: it may import every side.
 *
 * @module startup/programs
 */
import type { Db } from '@dorkos/db';
import { resolveDorkHome } from '../lib/dork-home.js';
import { callerOwnerAccountId } from '../routes/capability-caller.js';
import { recordAudit } from '../services/audit/audit-trail.js';
import { programDepsFor } from '../services/core/auth/programs/program-deps.js';
import { notify } from '../services/notifications/notification-service.js';

/**
 * The programs' deps, as boot builds them; building them sweeps and says the
 * carried-over notice.
 *
 * @param db - The server's database.
 */
export function wirePrograms(db: Db): ReturnType<typeof programDepsFor> {
  return programDepsFor(
    db,
    resolveDorkHome(),
    (payload) => void notify('program.carried_over', payload),
    recordAudit,
    callerOwnerAccountId
  );
}
