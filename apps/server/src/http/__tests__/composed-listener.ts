/**
 * The server's real routing for a test: the one Hono app with every route
 * group mounted (`http/hono-api.ts`), served through the front door as
 * `index.ts` serves it.
 */
import type { RequestListener } from 'node:http';
import type { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { frontDoorListener } from '../front-door.js';
import { composeFrontDoor, type HonoApiDeps } from '../hono-api.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import {
  runtimeMenuDomains,
  setRuntimeMenuReader,
} from '../../services/core/runtime-doors/runtime-menu-capabilities.js';
import { runtimeMenuReader } from '../../startup/steps/capability-wiring/runtime-menu-reader.js';
import {
  clientErrorDomain,
  type ClientErrorDeps,
} from '../../services/telemetry/reporters/client-error-capability.js';
import { readStateDoorDomain } from '../../services/identity/doors/read-state-capability.js';
import { repoStatusCapability } from '../../services/rooms/repo/repo-status-capability.js';
import { roomFollowCapabilities } from '../../services/rooms/follow/room-follow-capabilities.js';
import { roomControlCapabilities } from '../../services/rooms/manage/room-control-capabilities.js';
import { roomMembershipCapabilities } from '../../services/rooms/manage/room-membership-capabilities.js';
import { roomTalkCapabilities } from '../../services/rooms/manage/room-talk-capabilities.js';
import { getRoomMergeService, getRoomService } from '../../services/rooms/index.js';
import { createCapabilityHttpRoutes } from '../../routes/capability-http.js';
import type { MountedGroup } from './hono-group-listener.js';
import { roomReadDoorsDomain } from '../../services/rooms/doors/index.js';
import { roomDomainDeps } from '../../services/communities/index.js';
import { readStateDoorDeps } from '../../routes/read-cursors.js';
import { canvasDocReadDomain } from '../../services/canvas/doc-channel/doors/doc-read-capabilities.js';
import { docRouteAllowedRecorder } from '../../routes/canvas-doc-route-controls.js';
import { canvasDocWriteDomain } from '../../services/canvas/doc-channel/doors/doc-write-capabilities.js';
import { setCallerOwnerReader } from '../../routes/capability-caller.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { wireCallerLookups } from '../../services/canvas/doc-channel/__tests__/doc-channel-http.js';
import type { Db } from '@dorkos/db';
import type { DebugDeps } from '../../routes/debug.js';
import { computerReadsDomains } from '../../services/core/runtime-doors/computer-read-capabilities.js';
import { COMPUTER_READS_PORTS, wireComputerReaders } from './computer-reads-registry.js';
// The composed app launches turns, which read agent facts through the port; wired as boot does.
import '../../services/core/agent-identity/__tests__/wire-test-facts.js';
import '../../__tests__/wire-member-directory.js';

/**
 * A Node request listener routing as the running server does
 * ({@link composeFrontDoor}). Build it after `initAuth`.
 *
 * @param admission - The main listener's shared terminal state.
 * @param deps - What the route groups read, when the test hands them any.
 * @returns The listener.
 */
export function composedListener(
  admission: MainRequestAdmission,
  deps?: HonoApiDeps
): RequestListener {
  return frontDoorListener(composeFrontDoor(admission, deps));
}

/**
 * Route-group deps with a registry holding the session routes' doors on the
 * capability mount (DOR-4978): the turn controls (stop, stop a task, read the
 * queue) and a window's own (the day counts, the prompts waiting on a person,
 * the missed-turn report). The session routes wire both when they are built.
 *
 * @param deps - The rest of what the route groups read.
 * @returns The deps, with `capabilities` set.
 */
export function withTurnControls(deps: HonoApiDeps = {}): HonoApiDeps {
  return {
    ...deps,
    capabilities: composeRegistry([turnControlDomain, chatWindowDomain], { logger: noopLogger }),
  };
}

/** The rooms domain's own doors: the file status, the controls, the members and the talk. */
const ROOM_WRITES = [
  repoStatusCapability,
  ...roomControlCapabilities,
  ...roomMembershipCapabilities,
  ...roomTalkCapabilities,
  ...roomFollowCapabilities,
];

/**
 * Route-group deps with a registry holding the room doors the capability mount
 * serves (DOR-4978): `rooms.repo_status` on `GET /api/rooms/{id}/repo/status`, and
 * opening, changing and talking in a room with its controls (`ROOM_WRITES`), and a
 * room's JSON reads (the list, one room, its entries, files and canvas), over
 * the rooms and merge services the server's singletons hold when it is called,
 * so a test may set them afresh before each case.
 *
 * @param deps - The rest of what the route groups read.
 * @param readState - Also hold `read-cursors.advance`, as {@link withReadState} does.
 * @returns The deps, with `capabilities` set.
 */
export function withRoomDoors(deps: HonoApiDeps = {}, readState = false): HonoApiDeps {
  const roomDeps = {
    get rooms() {
      return getRoomService();
    },
    get merges() {
      return getRoomMergeService();
    },
  };
  // The room list, over whichever room service the test set, with no other community.
  const roomListDeps = {
    list: (...args: Parameters<ReturnType<typeof roomDomainDeps>['roomListDeps']['list']>) =>
      roomDomainDeps(getRoomService(), null, null).roomListDeps.list(...args),
  };
  return {
    ...deps,
    capabilities: composeRegistry(
      [
        { name: 'rooms', capabilities: ROOM_WRITES },
        roomReadDoorsDomain,
        ...(readState ? [readStateDoorDomain] : []),
      ],
      {
        logger: noopLogger,
        roomDeps: roomDeps as never,
        roomListDeps,
        ...(readState && { readStateDoorDeps }),
      }
    ),
  };
}

/**
 * The room doors of {@link withRoomDoors} as one route group, for a test that mounts the rooms
 * router on its own (`honoGroupListener`) and still uses a room through its moved doors.
 *
 * @returns The capability mount's routes for the room doors, at the root.
 */
export function roomDoorGroup(): MountedGroup {
  const registry = withRoomDoors().capabilities!;
  return {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: [...ROOM_WRITES, ...roomReadDoorsDomain.capabilities],
    }),
  };
}

/**
 * Route-group deps with a registry holding the crash-report intake
 * (`POST /api/errors`), which the capability mount serves (DOR-4978).
 *
 * @param capture - Stands in for scrubbing and sending one report.
 * @param deps - The rest of what the route groups read.
 * @returns The deps, with `capabilities` set.
 */
export function withCrashReports(
  capture: ClientErrorDeps['capture'],
  deps: HonoApiDeps = {}
): HonoApiDeps {
  return {
    ...deps,
    capabilities: composeRegistry([clientErrorDomain], {
      logger: noopLogger,
      clientErrorDeps: { capture },
    }),
  };
}

/**
 * The app's deps with the runtime menus (`GET /api/capabilities`, `/models`,
 * `/commands`, `/subagents`) on the capability mount, reading the runtime
 * registry as boot wires them (DOR-4978).
 *
 * @param deps - The rest of the app's deps.
 */
export function withRuntimeMenus(deps: HonoApiDeps = {}): HonoApiDeps {
  setRuntimeMenuReader(runtimeMenuReader());
  return {
    ...deps,
    capabilities: composeRegistry([...runtimeMenuDomains], { logger: noopLogger }),
  };
}

/**
 * Route-group deps with a registry holding `read-cursors.advance`, which the
 * capability mount serves on `PUT /api/read-cursors/{kind}/{id}` (DOR-4978),
 * over the stores the server's singletons hold.
 *
 * @param deps - The rest of what the route groups read.
 * @returns The deps, with `capabilities` set.
 */
export function withReadState(deps: HonoApiDeps = {}): HonoApiDeps {
  return {
    ...deps,
    capabilities: composeRegistry([readStateDoorDomain], { logger: noopLogger, readStateDoorDeps }),
  };
}

/**
 * Route-group deps with a registry holding a canvas document's reads and
 * writes, which the capability mount serves (DOR-5595, DOR-4978), over the document channel the test
 * hands the route groups. It reads `deps.docChannel` at call time, as boot
 * does, so a test may set or delete it after building the listener. It names
 * the owner for `context.caller` as boot does too.
 *
 * @param deps - The route groups' deps; `capabilities` is set on this same object.
 * @param db - The test's database, when its agents call them with their tokens.
 * @param debug - When given, the diagnostic reads (`GET /api/debug/*`) join the registry and
 *   read these live parts, and the mount gets the account-decision bar the document metrics
 *   declare, as boot wires them (DOR-4978).
 * @returns The same deps.
 */
export function withCanvasDocReads(
  deps: HonoApiDeps,
  db?: Db,
  debug?: () => DebugDeps | undefined
): HonoApiDeps {
  // `context.caller` names the owner by the reader boot hands it (`core-stores.ts`), and with
  // the test's database an agent by its folder, as boot does once Mesh is up.
  if (db) wireCallerLookups(db);
  else setCallerOwnerReader(() => readOwnerAccount()?.id ?? null);
  if (debug) {
    wireComputerReaders(debug);
    deps.capabilityPorts = COMPUTER_READS_PORTS;
  }
  deps.capabilities = composeRegistry(
    [canvasDocReadDomain, canvasDocWriteDomain, ...(debug ? computerReadsDomains : [])],
    {
      logger: noopLogger,
      canvasDocReadDeps: { channel: () => deps.docChannel },
      canvasDocWriteDeps: {
        channel: () => deps.docChannel,
        recordRouteAllowed: docRouteAllowedRecorder(() => deps.activity),
      },
    }
  );
  return deps;
}
