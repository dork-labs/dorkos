/**
 * How many apps are connected on this computer, for the daily usage snapshot
 * (DOR-5072). A plain count from the database: unlike the owner's connection
 * list, it asks no provider or DorkOS account anything.
 *
 * @module services/connectors/owner-lists/connected-app-count
 */
import {
  and,
  connections,
  connectorProviderInstances,
  count,
  eq,
  isNull,
  ne,
  type Db,
} from '@dorkos/db';

import { TEST_CONNECTOR_PROVIDER_TYPE } from '../connection-store.js';

/**
 * Count the kept, connected accounts, the scripted test provider's left out.
 *
 * @param db - The DorkOS database.
 */
export function countConnectedApps(db: Db): number {
  const row = db
    .select({ n: count() })
    .from(connections)
    .innerJoin(
      connectorProviderInstances,
      eq(connectorProviderInstances.id, connections.providerInstanceId)
    )
    .where(
      and(
        isNull(connections.removedAt),
        eq(connections.lifecycleState, 'connected'),
        ne(connectorProviderInstances.type, TEST_CONNECTOR_PROVIDER_TYPE)
      )
    )
    .get();
  return row?.n ?? 0;
}
