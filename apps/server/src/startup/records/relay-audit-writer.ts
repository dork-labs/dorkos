/**
 * The space's audit log, as the session relay writes its own rows through it
 * on a Mac (C23b part 2b, Security's C6 ruling). The relay is computer-side
 * code and names no audit store; this Mac's boot installs this writer, built
 * on the audit trail and read per call, so every relayed action stays the
 * owner's own row, exactly as before. A computer whose home is another
 * installs none: its relay reports `relay_action` records instead.
 *
 * @module startup/records/relay-audit-writer
 */
import type { RelayAuditWriter } from '../../services/core/session-relay/relay-audit.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';

/** The name the audit log gives the owner when no trail is set up. */
const OWNER_FALLBACK = { accountId: 'owner', kind: 'person', name: 'Owner' } as const;

/** The relay's writer on this Mac's audit trail. */
export const relayAuditWriterOnTrail: RelayAuditWriter = {
  owner: () => auditTrail()?.accounts.owner() ?? { ...OWNER_FALLBACK },
  system: () => auditTrail()?.accounts.system(),
  recordAudit: (row) => {
    recordAudit(row);
  },
};
