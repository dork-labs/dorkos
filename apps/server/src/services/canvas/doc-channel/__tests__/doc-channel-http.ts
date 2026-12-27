/**
 * The document channel's HTTP composition as boot builds it, with the room
 * routes' own caller check and the server's one caller order and person rule
 * (`startup/steps/connector-events-approvals.ts`).
 */
import { resolveCaller } from '../../../../routes/room-caller.js';
import { identifyCaller } from '../../../core/capabilities/context/caller.js';
import { createDocChannelHttpComposition } from '../http-composition.js';
import { roomAuthorFacts, roomWorkSpace } from '../../../rooms/service/room-author-facts.js';
import {
  createCanvasDocEventRoutes,
  documentActorOf,
  type DocChannelHttpSource,
} from '../../../../routes/canvas-doc-events.js';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../../../http/__tests__/hono-group-listener.js';
import { canvasDocReadDomain } from '../doors/doc-read-capabilities.js';
import { canvasDocWriteDomain } from '../doors/doc-write-capabilities.js';
import { agents, eq, type Db } from '@dorkos/db';
import { setAgentHomeRegistry } from '../../../core/agent-identity/agent-home.js';
import { setAgentPathLookup } from '../../../mesh/agent-path-lookup.js';
import { isPersonCaller, setCallerOwnerReader } from '../../../../routes/capability-caller.js';
import { readOwnerAccount } from '../../../core/auth/index.js';

/** Everything the composition takes but what boot passes in itself. */
type ComposeDeps = Omit<
  Parameters<typeof createDocChannelHttpComposition>[0],
  'resolveRoomCaller' | 'roomViewerFacts' | 'identifyCaller' | 'isPerson'
>;

/**
 * Compose the document channel's HTTP side for a test.
 *
 * @param deps - The services it composes over.
 */
export function composeDocChannelHttp(deps: ComposeDeps) {
  const roomViewerFacts = { authorFacts: roomAuthorFacts, workSpace: roomWorkSpace };
  return createDocChannelHttpComposition({
    ...deps,
    resolveRoomCaller: (caller, access) => resolveCaller(caller, access, 'doc-channel'),
    roomViewerFacts,
    identifyCaller,
    isPerson: isPersonCaller,
  });
}

/**
 * The document routes as the app serves them: the capability mount's reads and
 * writes (`doors/`, DOR-5595, DOR-4978) first, then the hand group's body rule
 * and controls, all over one document channel read per request.
 *
 * @param source - The document channel; `undefined` answers 503.
 */
export function canvasDocGroups(source: DocChannelHttpSource): MountedGroup[] {
  return [
    capabilityGroup(canvasDocReadDomain, { canvasDocReadDeps: { channel: source } }),
    capabilityGroup(
      canvasDocWriteDomain,
      { canvasDocWriteDeps: { channel: source } },
      { documentActor: (facts, access) => documentActorOf(source(), facts, access) }
    ),
    { path: '/api/canvas/docs', routes: createCanvasDocEventRoutes(source) },
  ];
}

/**
 * Wire the lookups the mount's `context.caller` reads, as boot does: the owner's
 * account (`setCallerOwnerReader`, `startup/steps/core-stores.ts`) and, once Mesh
 * is up, an agent by its folder (`setAgentPathLookup`, `setAgentHomeRegistry`),
 * over the test's own `agents` table. Returns the undo.
 *
 * @param db - The test's database.
 */
export function wireCallerLookups(db: Db): () => void {
  setCallerOwnerReader(() => readOwnerAccount()?.id ?? null);
  const at = (dir: string) => db.select().from(agents).where(eq(agents.projectPath, dir)).get();
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => at(dir) !== undefined,
    listRegisteredHomes: () =>
      db
        .select()
        .from(agents)
        .all()
        .map((agent) => agent.projectPath),
    managedWorkspaceOwner: () => null,
    roomsDir: null,
  });
  setAgentPathLookup({
    getByPath: (dir) => {
      const agent = at(dir);
      return agent ? { id: agent.id } : undefined;
    },
  });
  return () => {
    setCallerOwnerReader(() => null);
    setAgentPathLookup(undefined);
    setAgentHomeRegistry(undefined);
  };
}
