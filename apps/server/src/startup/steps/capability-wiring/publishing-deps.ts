/**
 * The deps of the page capabilities and the DorkOS Publish key setting (spec
 * `publish-and-share` §8, PS5), built for {@link module:startup/steps/capabilities}.
 *
 * This is where the space side's capabilities meet the computer side's copy
 * maker: the one port (`services/publishing/copy-port.ts`) is built here over
 * this computer's copy maker, so a later wiring can send the same request
 * across the space-computer contract instead (§13.6) with no change to the
 * capabilities.
 *
 * @module startup/steps/capability-wiring/publishing-deps
 */
import { clampPublishingLimits } from '@dorkos/shared/config-schema';
import type { MeshCore } from '@dorkos/mesh';
import type { PublishingDeps } from '../../../services/publishing/publishing-deps.js';
import type { WireRoomsResult } from '../rooms.js';

import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import {
  resolveChildBundle,
  verifyDevChildBundle,
} from '../../../services/core/child-bundle/child-bundle.js';
import { markCallerTurnOutsider } from '../../../services/core/capabilities/mark-caller-turn.js';
import { captureCloudV1Context } from '../../../services/core/cloud/v1-client.js';
import { configManager } from '../../../services/core/config-manager.js';
import { EncryptedFileCredentialStore } from '../../../services/core/credential-provider.js';
import {
  recordMarkRefused,
  keptGateHolds,
} from '../../../services/core/turn-power/outsider-turn.js';
import { recordAudit, runAsAgent } from '../../../services/record/audit/audit-trail.js';
import { createCloudPublishKeySource } from '../../../services/publishing/cloud-publish-key.js';
import {
  createLocalCopyPort,
  type PublishCopyLimits,
} from '../../../services/publishing/copy-port.js';
import {
  createDocRenderThread,
  docRenderWorkerBundle,
} from '../../../services/publishing/doc-render-thread.js';
import { setOwnPageResolver } from '../../../services/canvas/index.js';
import {
  createPageRecordStore,
  createPublishingKeyStore,
  findOwnPageByOrigin,
} from '../../../services/publishing/index.js';
import {
  checkPathsForPublish,
  walkFolderForPublish,
} from '../../../services/publishing-copy/index.js';
import { env } from '../../../env.js';
import { resolveDorkHome } from '../../../lib/dork-home.js';

/**
 * The copy maker's limits from `publishing.limits`, held to the service's
 * maximum by the copy maker's own clamp. DorkOS Publish still applies its own
 * stated limits at every upload.
 *
 * @param read - Reads one dotted config key.
 */
function readCopyLimits(read: (key: string) => unknown): PublishCopyLimits {
  return clampPublishingLimits(read('publishing.limits'));
}

/**
 * The deps, over this computer's copy maker, the encrypted credential store and
 * the agent registry.
 *
 * @param meshCore - The agent registry, read per call; absent before mesh starts.
 * @param roomStore - This computer's rooms, for the room a page's chat sat in.
 */
export function publishingDepsFor(
  meshCore: () => MeshCore | undefined,
  roomStore: Pick<WireRoomsResult['roomStore'], 'getRoom' | 'sessionLedger'>
): Pick<CapabilityDeps, 'publishingDeps'> {
  const dorkHome = resolveDorkHome();
  const keys = createPublishingKeyStore(new EncryptedFileCredentialStore(dorkHome));
  // A doc is parsed on its own thread, from the file the build ships beside the server. A
  // development bundle is re-hashed just before it loads, as the shell guard's is; one that
  // changed refuses the doc, and the next doc rebuilds it.
  const docThread = createDocRenderThread(async () => {
    const file = await resolveChildBundle(docRenderWorkerBundle(dorkHome));
    if (!(await verifyDevChildBundle(file))) throw new Error('The doc renderer changed on disk.');
    return file;
  });
  const publishingDeps: PublishingDeps = {
    copy: createLocalCopyPort(
      dorkHome,
      { walk: walkFolderForPublish, checkPaths: checkPathsForPublish },
      docThread
    ),
    docThread,
    records: createPageRecordStore(dorkHome),
    keys,
    serviceUrl: () => env.DORKOS_PUBLISH_URL,
    cloudKey: createCloudPublishKeySource({ keys, captureContext: captureCloudV1Context }),
    copyLimits: () => readCopyLimits((key) => configManager.getDot(key)),
    sharingOn: () => configManager.getDot('publishedPages.enabled') === true,
    agentFolderOf: (agentId) => meshCore()?.agentRegistry.get(agentId)?.projectPath,
    agentIdOf: (folder) => meshCore()?.getByPath(folder)?.id,
    agentNameOf: (agentId) => {
      const agent = meshCore()?.get(agentId);
      return agent?.displayName ?? agent?.name;
    },
    // What a person calls the room: `#slug` for a channel, the title otherwise (`roomDisplayTitle`).
    roomOfChat: (chatId) => {
      const roomId = roomStore.sessionLedger.bindingForSession(chatId)?.roomId;
      const room = roomId ? roomStore.getRoom(roomId) : undefined;
      if (!room) return undefined;
      return {
        roomId: room.id,
        name: room.kind === 'channel' && room.slug ? `#${room.slug}` : room.title,
      };
    },
    // A page outsiders read is an outside send: a gate the Outside text switch never lifts (D9).
    turnReadOutsideWords: (context) =>
      keptGateHolds(context.sessionId, context.identity?.agentPath),
    recordMarkRefused: (context, action) =>
      recordMarkRefused(
        { sessionId: context.sessionId, agentPath: context.identity?.agentPath },
        action,
        'page-share'
      ),
    markOutside: (context) =>
      // A published page holds words another turn stored: carried, so no arrival time is kept.
      markCallerTurnOutsider(
        context,
        { kind: 'dorkos-tool', tool: 'page-read' },
        { carried: true }
      ),
    audit: (context, input) =>
      runAsAgent(context.identity, context.sessionId, () => void recordAudit(input), {
        inSession: context.mcpServer === 'in-session',
      }),
  };
  // A canvas asked to open one of this install's own pages shows the owner a copy of it.
  setOwnPageResolver((url) => findOwnPageByOrigin(publishingDeps, url));
  return { publishingDeps };
}
