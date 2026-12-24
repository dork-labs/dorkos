/**
 * Boot wiring for the owner's trusted sources (spec `fewer-asks` §7.2): written only by the
 * person-only routes and the permission Undo, each change one history line and one audit row. A
 * narrowed add is held to the app the connector store says the account belongs to.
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

/**
 * Set where the trusted sources are stored and how each change is recorded.
 *
 * @param db - The database the connector store lives in.
 * @param activity - The permission history's writer.
 */
export function wireTrustedSourceWrites(db: Db, activity: Pick<ActivityService, 'emit'>): void {
  setTrustedSourceWrites({
    store: configTrustedSourceStore(configManager),
    activity,
    audit: recordAudit,
    connectionToolkit: (id) =>
      db
        .select({ toolkit: connections.toolkit })
        .from(connections)
        .where(eq(connections.id, id))
        .get()?.toolkit,
  });
}
