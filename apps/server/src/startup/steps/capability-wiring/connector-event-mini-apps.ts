/**
 * What the owner's subscribe route reads to let a subscription name a mini app
 * (spec `one-wake-and-watchers` §10.3): the installed copies, their approvals,
 * and the owner's DorkBot, all read when the route runs.
 *
 * @module startup/steps/capability-wiring/connector-event-mini-apps
 */
import path from 'node:path';
import type { Db } from '@dorkos/db';
import type { ConnectorEventMiniApps } from '../../../services/connectors/events/event-receivers.js';
import type { AppEventDelivery } from '../../../services/connectors/events/app-delivery.js';
import { configManager } from '../../../services/core/config-manager.js';
import {
  connectionEventReceivers,
  holdsLiveReadGrant,
  whyNotReceiveConnectionEvent,
} from '../../../services/extensions/connections/connection-event-receivers.js';
import { createAppEventRoutesPort } from '../../../services/connectors/events/app-routes.js';
import { setAppRouteAudit } from '../../../services/connectors/events/app-route-audit.js';
import { setAppEventRoutes } from '../../../services/extensions/removal/app-event-routes-port.js';
import { recordAudit } from '../../../services/record/audit/audit-trail.js';
import { extensionConnectionEvents } from '../../../services/extensions/connections/extension-connection-events.js';
import { DORKBOT_AGENT_NAME } from '../../../services/mesh/ensure-dorkbot.js';
import type { ServerRefs } from '../../server-refs.js';

/**
 * Build the route's mini app check.
 *
 * @param refs - The server's live references, read per call (the mesh and extensions start later).
 * @param dorkHome - DorkOS's data directory, where DorkBot's folder is.
 * @param db - The machine store, where a mini app's read grants are.
 */
export function connectorEventMiniApps(
  refs: ServerRefs,
  dorkHome: string,
  db: Db
): ConnectorEventMiniApps {
  const dorkBotFolder = path.join(dorkHome, 'agents', DORKBOT_AGENT_NAME);
  return {
    mayReceive: (extensionId, service, eventType) =>
      whyNotReceiveConnectionEvent(
        refs.extensionManager?.listRecords() ?? [],
        configManager.get('extensions'),
        extensionId,
        service,
        eventType
      ) === null,
    nameOf: (extensionId) => refs.extensionManager?.get(extensionId)?.manifest.name,
    receiversFor: (service) =>
      connectionEventReceivers(
        refs.extensionManager?.listRecords() ?? [],
        configManager.get('extensions'),
        service
      ),
    holdsReadGrant: (extensionId, connectionId) =>
      holdsLiveReadGrant(db, extensionId, connectionId),
    // Both: the registry's flag comes from the manifest, the folder is DorkOS's own.
    dorkBotId: () => {
      const agent = refs.meshCore?.getByPath(dorkBotFolder);
      return agent && refs.meshCore?.agentRegistry.get(agent.id)?.isSystem === true
        ? agent.id
        : undefined;
    },
  };
}

/**
 * Build the delivery worker's mini app side: the one handler registry, and the
 * check it makes at every delivery that the copy as it is now may still
 * receive (the same check the subscribe route makes, plus a live read grant).
 *
 * @param refs - The server's live references, read per call.
 * @param db - The machine store.
 * @param stage - Stage the hosted removal of one revoked managed generation.
 */
export function connectorEventAppDelivery(
  refs: ServerRefs,
  db: Db,
  stage: AppEventDelivery['stage']
): AppEventDelivery {
  return {
    events: extensionConnectionEvents,
    whyRefused: (check) => {
      // No copy listed is not an uninstall: the first scan isn't awaited at
      // boot and a failed start clears the list. Removal ends routes itself.
      if (!refs.extensionManager?.get(check.extensionId)) return 'not_ready';
      const why = whyNotReceiveConnectionEvent(
        refs.extensionManager.listRecords(),
        configManager.get('extensions'),
        check.extensionId,
        check.service,
        check.eventType
      );
      if (why === 'uninstalled') return 'not_ready';
      return (
        why ??
        (holdsLiveReadGrant(db, check.extensionId, check.connectionId) ? null : 'grant_removed')
      );
    },
    stage,
  };
}

/**
 * Hand the route table's two outside doors in, once at startup: removal ends a
 * removed mini app's routed subscriptions through the port, and every route
 * move is written to the audit trail (§10.3).
 *
 * @param db - The machine store.
 * @param stage - Stage the hosted removal of one revoked managed generation.
 */
export function wireAppEventRoutes(db: Db, stage: AppEventDelivery['stage']): void {
  setAppEventRoutes(createAppEventRoutesPort(db, stage));
  setAppRouteAudit(recordAudit);
}
