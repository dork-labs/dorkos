/**
 * Boot wiring for the owner's trusted sources (spec `fewer-asks` §7.2): written only by the
 * person-only routes and the permission Undo, each change one history line and one audit row. A
 * narrowed add is held to the app the connector store says the account belongs to, and a connector
 * read proves its place only while an entry narrows its account. A card that names the app a turn
 * read (spec §8.4) gets its name from the same store.
 *
 * @module startup/steps/permissions/trusted-sources-wiring
 */
import { connections, eq, type Db } from '@dorkos/db';
import type { ActivityService } from '../../../services/record/activity/activity-service.js';
import { recordAudit } from '../../../services/record/audit/audit-trail.js';
import { configManager } from '../../../services/core/config-manager.js';
import {
  configTrustedSourceStore,
  setTrustedSourceWrites,
} from '../../../services/core/permissions/index.js';
import { setMarkReasonAppNames } from '../../../services/core/turn-power/mark-record/card-reason.js';
import { serviceName } from '../../../services/connectors/execution/approval-card/service-action.js';
import { connectionIsNarrowed } from '../../../services/core/turn-power/mark-record/trusted-sources.js';
import {
  readScopeProver,
  type ReadScopeDeps,
  type ReadScopeProver,
} from '../../../services/connectors/execution/read-scope/read-scope-proof.js';

/**
 * The prover a connector read runs to name the place inside an account it came from, for an
 * entry narrowed to it, reading through the same services the read itself uses.
 *
 * @param reads - The connector authorization, broker and database.
 */
export function wireReadScope(reads: Omit<ReadScopeDeps, 'narrowed'>): ReadScopeProver {
  return readScopeProver({ ...reads, narrowed: connectionIsNarrowed });
}

/**
 * Set where the trusted sources are stored and how each change is recorded, and how a card names
 * the app behind a connection a turn read.
 *
 * @param db - The database the connector store lives in.
 * @param activity - The permission history's writer.
 */
export function wireTrustedSourceWrites(db: Db, activity: Pick<ActivityService, 'emit'>): void {
  const connectionToolkit = (id: string) =>
    db
      .select({ toolkit: connections.toolkit })
      .from(connections)
      .where(eq(connections.id, id))
      .get()?.toolkit;
  setMarkReasonAppNames((id) => {
    const toolkit = connectionToolkit(id);
    return toolkit === undefined ? undefined : serviceName(toolkit);
  });
  setTrustedSourceWrites({
    store: configTrustedSourceStore(configManager),
    activity,
    audit: recordAudit,
    connectionToolkit,
  });
}
