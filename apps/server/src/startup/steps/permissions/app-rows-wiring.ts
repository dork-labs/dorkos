/**
 * Boot wiring for the connected-app rows of the permissions list: which accounts have rows, what
 * else the rows read of the server, and clearing an account's rows once it is disconnected.
 *
 * @module startup/steps/permissions/app-rows-wiring
 */
import { and, connections, eq, isNull, type Db } from '@dorkos/db';
import {
  normalizeToolkit,
  PAID_BY_DEFAULT_TOOLKITS,
} from '@dork-labs/connector-providers/connector-schemas';
import { logger, logError } from '../../../lib/logger.js';
import type { ConnectorAuthorityCleanupService } from '../../../services/connectors/authority-cleanup-service.js';
import {
  accountName,
  serviceName,
} from '../../../services/connectors/execution/approval-card/service-action.js';
import { isLanAccessOpen } from '../../../services/core/lan-access/lan-trust.js';
import { ownerMadeRecord } from '../../../services/core/owner-made.js';
import type { PermissionService } from '../../../services/core/permissions/permission-service.js';
import type { PermissionServiceDeps } from '../../../services/core/permissions/permission-service-deps.js';

const PAID_APPS: ReadonlySet<string> = new Set([...PAID_BY_DEFAULT_TOOLKITS].map(normalizeToolkit));

/**
 * What the connected-app rows read of the server, live on every read.
 *
 * @param db - The database the connector store lives in.
 */
export function appRowSources(db: Db): NonNullable<PermissionServiceDeps['apps']> {
  return {
    accounts: () =>
      db
        .select({
          connectionId: connections.id,
          toolkit: connections.toolkit,
          connectionLabel: connections.label,
          identityHint: connections.identityHint,
        })
        .from(connections)
        .where(and(eq(connections.lifecycleState, 'connected'), isNull(connections.removedAt)))
        .orderBy(connections.toolkit, connections.label)
        .all()
        .map((row) => ({
          connectionId: row.connectionId,
          app: serviceName(row.toolkit),
          account: accountName(row),
          paid: PAID_APPS.has(normalizeToolkit(row.toolkit)),
        })),
    networkOpen: isLanAccessOpen,
    ownerMade: (agentId) => ownerMadeRecord()?.isOwnerMade(agentId) === true,
  };
}

/**
 * Clear an account's saved choices once it is disconnected, so they never wait for a later sign-in.
 *
 * @param cleanup - Hears about each disconnected account.
 * @param permissions - The one writer of permissions.
 */
export function clearRowsOnDisconnect(
  cleanup: Pick<ConnectorAuthorityCleanupService, 'onConnectionRemoved'>,
  permissions: Pick<PermissionService, 'forgetAppAccount'>
): void {
  cleanup.onConnectionRemoved((connectionId) => {
    permissions.forgetAppAccount(connectionId).catch((err: unknown) => {
      logger.error("[Permissions] could not clear a disconnected account's choices", logError(err));
    });
  });
}
