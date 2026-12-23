/**
 * What the owner's subscribe route reads to let a subscription name a mini app
 * (spec `one-wake-and-watchers` §10.3): the installed copies, their approvals,
 * and the owner's DorkBot, all read when the route runs.
 *
 * @module startup/steps/capability-wiring/connector-event-mini-apps
 */
import path from 'node:path';
import type { ConnectorEventMiniApps } from '../../../routes/connector-events.js';
import { configManager } from '../../../services/core/config-manager.js';
import { mayReceiveConnectionEvent } from '../../../services/extensions/connections/connection-event-receivers.js';
import { DORKBOT_AGENT_NAME } from '../../../services/mesh/ensure-dorkbot.js';
import type { ServerRefs } from '../../server-refs.js';

/**
 * Build the route's mini app check.
 *
 * @param refs - The server's live references, read per call (the mesh and extensions start later).
 * @param dorkHome - DorkOS's data directory, where DorkBot's folder is.
 */
export function connectorEventMiniApps(refs: ServerRefs, dorkHome: string): ConnectorEventMiniApps {
  const dorkBotFolder = path.join(dorkHome, 'agents', DORKBOT_AGENT_NAME);
  return {
    mayReceive: (extensionId, service, eventType) =>
      mayReceiveConnectionEvent(
        refs.extensionManager?.listRecords() ?? [],
        configManager.get('extensions'),
        extensionId,
        service,
        eventType
      ),
    // Both: the registry's flag comes from the manifest, the folder is DorkOS's own.
    dorkBotId: () => {
      const agent = refs.meshCore?.getByPath(dorkBotFolder);
      return agent && refs.meshCore?.agentRegistry.get(agent.id)?.isSystem === true
        ? agent.id
        : undefined;
    },
  };
}
