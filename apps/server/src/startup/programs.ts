/**
 * Hand the registry the owner's programs (DOR-5313), composed from the parts
 * boot already holds: the database, the data folder, the audit trail, the
 * owner account id reader the capability caller was handed
 * (`routes/capability-caller.ts`), the notification service, for the
 * owner's carried-over notice, and the audit trail's reader of each key's last
 * remote use (DOR-4206).
 * A composition root: it may import every side.
 *
 * @module startup/programs
 */
import type { Db } from '@dorkos/db';
import { resolveDorkHome } from '../lib/dork-home.js';
import { callerOwnerAccountId } from '../routes/capability-caller.js';
import { recordAudit } from '../services/record/audit/audit-trail.js';
import type { CarriedOverNoticePort } from '../services/core/auth/programs/carried-over-notice.js';
import { programDepsFor } from '../services/core/auth/programs/program-deps.js';
import { lastRemoteMcpUseAt } from '../services/core/auth/remote-mcp-audit.js';
import {
  notify,
  resolveStanding,
  unresolvedStanding,
} from '../services/notifications/notification-service.js';

/**
 * The carried-over notice through the notification service. Which episode is
 * open is read from the Inbox once, then kept here, so a change made the
 * moment after a raise never raises a second one before the first is stored.
 */
function carriedOverNotice(): CarriedOverNoticePort {
  let open: string | undefined | null = null;
  return {
    openSince() {
      if (open === null) {
        const row = unresolvedStanding('program.carried_over')[0];
        const since = (row?.payload as { since?: unknown } | undefined)?.since;
        open = row ? (typeof since === 'string' ? since : row.createdAt) : undefined;
      }
      return open;
    },
    raise(notice) {
      open = notice.since;
      void notify('program.carried_over', notice);
    },
    resolve(notice) {
      open = undefined;
      void resolveStanding('program.carried_over', notice, { outcome: 'cleared' });
    },
  };
}

/**
 * The programs' deps, as boot builds them; building them runs the boot sweep
 * and raises or closes the owner's carried-over notice.
 *
 * @param db - The server's database.
 * @param hooks - What else hears of a revoke: a program's claims on work end at
 *   once (DOR-5463).
 */
export function wirePrograms(
  db: Db,
  hooks: { onRevoked?: (keyId: string) => void } = {}
): ReturnType<typeof programDepsFor> {
  const built = programDepsFor(
    db,
    resolveDorkHome(),
    recordAudit,
    callerOwnerAccountId,
    carriedOverNotice(),
    lastRemoteMcpUseAt
  );
  return hooks.onRevoked
    ? { programDeps: { ...built.programDeps, onRevoked: hooks.onRevoked } }
    : built;
}
