/**
 * Where `workspace_snapshot`'s counts come from (DOR-5072): one existing read
 * per count, taken live from the server's services at the moment of the check.
 * Nothing is stored. Nothing names an agent, a room, a person or a path: only
 * how many there are leaves this file.
 *
 * @module startup/steps/capability-wiring/workspace-snapshot-sources
 */
import type { Db } from '@dorkos/db';

import { countConnectedApps } from '../../../services/connectors/owner-lists/connected-app-count.js';
import { getCloudLinkManager } from '../../../services/core/auth/cloud-link.js';
import { tunnelManager } from '../../../services/core/tunnel-manager.js';
import { runningHeartbeats } from '../../../services/heartbeats/heartbeats-wiring.js';
import { scanInstallationsAcrossScopes } from '../../../services/marketplace/installed-scanner.js';
import { PushSubscriptionStore } from '../../../services/notifications/push-subscription-store.js';
import { getRoomAuthors } from '../../../services/rooms/index.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import { WorkQueueStore } from '../../../services/work-queue/work-queue-store.js';
import type { ReadWorkspaceCounts } from '../../../services/telemetry/reporters/workspace-snapshot.js';
import { firstStartOf } from '../../../services/extensions/boot/extension-readiness.js';

/** How far back "created in the last 7 days" reaches. */
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** The relay adapter types that are chat connections. */
const CHAT_ADAPTER_TYPES: ReadonlySet<string> = new Set(['telegram', 'slack']);

/**
 * The live services the readers count, as the server's refs hold them: each is
 * `undefined` until its startup step runs, or when it is turned off.
 */
export interface WorkspaceSnapshotRefs {
  /** The agent directory. */
  meshCore: { list(): Array<{ id: string; isSystem?: boolean; registeredAt: string }> } | undefined;
  /** Mini apps. */
  extensionManager: { listPublic(): Array<{ origin: 'core' | 'user' }> } | undefined;
  /** Chat connections (relay adapters). */
  adapterManager: { listAdapters(): Array<{ config: { type: string } }> } | undefined;
  /** Schedules. */
  taskStore: { getTasks(): unknown[] } | undefined;
  /** Workspaces. */
  managedWorkspaces: { list(): unknown[] } | undefined;
}

/** What the readers need. */
export interface WorkspaceSnapshotSourceDeps {
  /** The server's live references; read at check time, never at wiring time. */
  refs: WorkspaceSnapshotRefs;
  /** The DorkOS database. */
  db: Db;
  /** Resolved data directory (marketplace installs). */
  dorkHome: string;
  /** Clock override (tests). */
  now?: () => number;
}

/**
 * Build the reader the install funnel calls once a day. It resolves `null`
 * until the agent directory and mini apps have started, or when a read throws,
 * so an early check waits for a later one instead of sending zeros.
 *
 * @param deps - Live references, the database and the data directory.
 */
export function workspaceSnapshotSources(deps: WorkspaceSnapshotSourceDeps): ReadWorkspaceCounts {
  const rooms = new RoomStore(deps.db);
  const queues = new WorkQueueStore(deps.db);
  const push = new PushSubscriptionStore(deps.db);
  const now = deps.now ?? Date.now;

  return async () => {
    const { meshCore, extensionManager, adapterManager, taskStore, managedWorkspaces } = deps.refs;
    if (!meshCore || !extensionManager) return null;
    // The first mini-app scan runs behind the open port: until it is done (or
    // after it failed, which reads as no mini apps at all) the count waits too.
    if (firstStartOf(extensionManager).state !== 'ready') return null;
    try {
      const agents = meshCore.list().filter((agent) => !agent.isSystem);
      const since = now() - SEVEN_DAYS_MS;
      const roomIds = rooms.listRooms().map((room) => room.id);
      const memberIds = rooms.listMembersForRooms(roomIds).map((member) => member.authorId);
      const people = [...getRoomAuthors().getMany(memberIds).values()].filter(
        (author) => author.kind === 'human'
      );
      const heartbeats = runningHeartbeats()?.runner;
      const packages = await scanInstallationsAcrossScopes(deps.dorkHome, []);
      return {
        agents: agents.length,
        agentsCreated7d: agents.filter((agent) => Date.parse(agent.registeredAt) >= since).length,
        rooms: rooms.listRooms({ kind: 'channel' }).length,
        directChats: rooms.listRooms({ kind: 'dm' }).length,
        roomPeople: people.length,
        chatConnections: (adapterManager?.listAdapters() ?? []).filter(({ config }) =>
          CHAT_ADAPTER_TYPES.has(config.type)
        ).length,
        connectedApps: countConnectedApps(deps.db),
        schedules: taskStore?.getTasks().length ?? 0,
        beatsOn: heartbeats
          ? agents.filter((agent) => heartbeats.nextBeatAt(agent.id) !== null).length
          : 0,
        workQueues: agents.filter((agent) => queues.settings(agent.id).enabled).length,
        miniApps: extensionManager.listPublic().filter((ext) => ext.origin === 'user').length,
        packages: packages.length,
        workspaces: managedWorkspaces?.list().length ?? 0,
        cloudLinked: getCloudLinkManager().isLinked(),
        tunnelRunning: tunnelManager.isRunning,
        pushOn: push.all().length > 0,
      };
    } catch {
      return null;
    }
  };
}
