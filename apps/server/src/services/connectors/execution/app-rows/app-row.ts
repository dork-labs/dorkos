/**
 * Which rows of the permissions list one connected-app call follows, from its stored class, its
 * name and the arguments it runs with. More than one row means the call can't be placed, so the
 * strictest of them decides.
 *
 * @module services/connectors/execution/app-rows/app-row
 */
import {
  connectorActionRows,
  type ConnectorActionRow,
} from '@dork-labs/connector-providers/composio';
import { isPaidOperation } from '@dorkos/shared/connector-schemas';
import { writesBackSupported } from '../../access/team-writes/write-rules.js';
import type { AuthorizedConnectorExecution } from '../authorization-service.js';

/** The connections whose action names come from the Composio catalog, not from the app's server. */
const CATALOG_PROVIDERS: ReadonlySet<string> = new Set(['composio', 'dorkos-managed']);

/** The rows one call follows, and whether it also follows the row for spending money. */
export interface AppCallRows {
  readonly rows: readonly ConnectorActionRow[];
  readonly paid: boolean;
}

/**
 * The rows one authorized connected-app call follows.
 *
 * A write goes on the change row alone only when this call stays in the account, or the app keeps
 * every write inside the team's own workspace. A server that names its own actions gets every row,
 * because its names are its own word for what they do.
 *
 * @param call - The operation as stored, and the connection it runs through.
 * @param reachesOutside - Whether this call, with its arguments, reaches people outside the team.
 */
export function appCallRows(
  call: Pick<AuthorizedConnectorExecution, 'operation'> & {
    readonly provider: Pick<AuthorizedConnectorExecution['provider'], 'type'>;
  },
  reachesOutside: boolean
): AppCallRows {
  const { toolkit, operationSlug, capabilityClassification } = call.operation;
  const paid = isPaidOperation({ toolkit, operationSlug });
  if (capabilityClassification !== 'read' && !CATALOG_PROVIDERS.has(call.provider.type)) {
    return { rows: ['change', 'send', 'delete'], paid };
  }
  const rows = connectorActionRows({
    toolkit,
    operationSlug,
    classification: capabilityClassification,
  });
  const unsettledWrite =
    capabilityClassification === 'write' && rows.length === 2 && rows.includes('change');
  if (unsettledWrite && (writesBackSupported(toolkit) || !reachesOutside)) {
    return { rows: ['change'], paid };
  }
  return { rows, paid };
}
