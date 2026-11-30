/**
 * Hand the registry the owner's programs (DOR-5313), composed from the parts
 * boot already holds: the database, the data folder, the audit trail and the
 * owner account id reader the capability caller was handed
 * (`routes/capability-caller.ts`).
 * A composition root: it may import every side.
 *
 * @module startup/programs
 */
import type { Db } from '@dorkos/db';
import { resolveDorkHome } from '../lib/dork-home.js';
import { callerOwnerAccountId } from '../routes/capability-caller.js';
import { recordAudit } from '../services/audit/audit-trail.js';
import { programDepsFor } from '../services/core/auth/programs/program-deps.js';

/**
 * The programs' deps, as boot builds them; building them runs the boot sweep.
 *
 * @param db - The server's database.
 */
export function wirePrograms(db: Db): ReturnType<typeof programDepsFor> {
  return programDepsFor(db, resolveDorkHome(), recordAudit, callerOwnerAccountId);
}
