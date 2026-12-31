/**
 * In-process server boot for the eval harness (`@dorkos/evals`, spec
 * eval-harness). Wires the SUBSET of `index.ts start()` that a driven turn
 * needs — the config store, the consolidated DB + migrations, the durable
 * session-event store, and a registered `TestModeRuntime` as the default — then
 * builds the app via `composeFrontDoor()`. Everything is scoped to `dorkHome`,
 * so a boot never touches the developer's real `~/.dork`.
 *
 * WHY THIS EXISTS: `composeFrontDoor()` alone mounts only routes. The runtime
 * registry, the DB handle, and the session-event store are process-global
 * singletons that `start()` wires and the routes do not — so a bare server
 * answers `/api/health` but 400s / 500s the moment a real turn is triggered (no
 * runtime registered). The harness needs a REAL turn to stream on `test-mode`
 * (the `widget-round-trip` eval), which requires exactly that wiring.
 *
 * This is a TEST / HARNESS surface — never on the production `start()` path.
 * Because it mutates the process-global singletons (registry, DB handle, event
 * store), in-process harness servers boot SERIALLY: the credentialed
 * child-process tier is where per-eval isolation gets real.
 *
 * @module harness-boot
 */
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { RequestListener } from 'node:http';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import { MeshCore } from '@dorkos/mesh';
import { frontDoorListener } from './http/front-door.js';
import { composeFrontDoor } from './http/hono-api.js';
import { recentChats, wireChatReads } from './startup/reads/chat-reads.js';
import { MainRequestAdmission } from './services/core/lifecycle/main-request-admission.js';
import { initBoundary } from './lib/boundary.js';
import { logger } from './lib/logger.js';
import { holdPausesHere, registerComputerFacts } from './startup/compose/computer.js';
import { openSettings } from './startup/compose/infra.js';
import {
  foldAgentIds,
  pauseEntries,
  wireMembers,
  wireSpacePorts,
  wireTurnHeld,
} from './startup/compose/space.js';
import { personSessionRequired } from './services/core/auth/gate-policy.js';
import { getOrCreateInstanceId } from './lib/instance-id.js';
import { configDoorDeps } from './routes/config.js';
import { initAgentIdentityService } from './services/core/agent-identity/index.js';
import { wireProcessTokenPort } from './startup/steps/work-graph.js';
import { requireSpaceTurns } from '@dorkos/shared/space-turn-port';
import { wireSpaceTurns } from './startup/runtimes/space-turn-wiring.js';
import { wireTurnRules } from './startup/runtimes/turn-rules-wiring.js';
import { composeDorkOsCapabilityRegistry } from './services/core/self-description/dorkos-registry.js';
import { runtimeRegistry } from './services/core/runtime-registry.js';
import { setChatTurnRecordDb } from './services/core/turn-power/chat-row/chat-turn-record.js';
import { setOutsideWordsDb } from './services/core/turn-power/outside-words.js';
import { setEverOutsideDb } from './services/core/turn-power/mark-record/ever-outside.js';
import { setSwitchReadsDb } from './services/core/turn-power/mark-record/switch-reads.js';
import { wireChainOrigins } from './services/core/turn-power/chain-origin/origin-seam.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from './services/core/turn-power/chat-rise-facts.js';
import {
  SessionEventStore,
  StagedContextStore,
  setSessionEventStore,
  setStagedContextStore,
} from './services/session/index.js';
import {
  createRoomSubsystem,
  setRoomAttachmentStores,
  setRoomInternals,
  setRoomService,
} from './services/rooms/index.js';
import { finishTargetedTurnsAtRunEnd } from './services/rooms/canvas/targeted-turn-end.js';
import { setRoomTurnDoor } from './services/rooms/turn-door/door.js';
import { resolveTurnRuntimeType } from './services/runtimes/shared/resolve-agent-runtime-type.js';
import { continuedRoomRunIsCurrent } from './services/runs/effects/move-waiting-run.js';
import { LocalRoomAttachmentStore } from './services/rooms/attachments/local-room-attachment-store.js';
import { wireChatRekey, wireSessionListSpaceView } from './startup/space-views.js';
import { ulid } from 'ulidx';
import {
  getRunRecord,
  handOverTurn,
  installRunRecord,
  setRoomSlotSeat,
  startRunEffects,
  turnPort,
  uninstallRunRecord,
} from './services/runs/index.js';
import { getComputerTurnPort, setComputerTurnPort } from './services/session/turn-port/index.js';
import { wireRecordPorts } from './startup/records/record-ports.js';
import { setComputerReads } from './services/core/computer-reads/computer-reads.js';
import { createComputerTurnPort } from './services/session/turn-port/computer-turn-port.js';
import { isAgentLaunchCapFull } from './services/session/launch/launch-cap.js';
import { agentPause } from './services/mesh/pause/agent-pause.js';

/** A booted in-process harness server: its routing plus a DB-closing teardown. */
export interface InProcessTestServer {
  /**
   * The server's routing, as the running server serves it: the front door
   * built by `composeFrontDoor()`, with every route group mounted on the
   * chain (routes + a registered test-mode runtime).
   */
  listener: RequestListener;
  /** Close the sandbox DB handle so the sandbox directory can be removed cleanly. */
  dispose: () => void;
}

/**
 * Boot an in-process `test-mode` server against a sandbox `DORK_HOME`. Registers
 * the deterministic `TestModeRuntime` as the default so a triggered turn streams
 * end-to-end with no real model. Safe to call repeatedly in one process — the
 * registry, DB handle, and event store are OVERWRITTEN each boot (serial only).
 *
 * The steps it shares with `start()` in `index.ts` come from `startup/compose/`
 * (spec `computer-side-starts-alone` §7.1, I6). What it still wires by hand
 * below is the subset of `start()`'s larger steps a driven turn needs, until
 * those steps are split into shared functions too. It skips `loadLocalSpaceId`
 * on purpose: it runs only test-mode turns, which never read the space id. It
 * leaves the Claude account applier unwired on purpose: test-mode signs in to
 * no Claude account, so an account write here has nothing to re-derive.
 *
 * @param dorkHome - The sandbox data directory every wired singleton is scoped to.
 * @returns The server's routing and a teardown that closes the DB.
 */
export async function bootInProcessTestServer(dorkHome: string): Promise<InProcessTestServer> {
  registerComputerFacts();
  // Config store first — the session gate reads it on every request; without
  // it every request 500s (spec eval-harness Errata, in-process boot recipe).
  // A settings file it cannot use is the caller's error to report, not an exit.
  openSettings(dorkHome, { onBadSettings: 'throw' });
  wireSpacePorts(dorkHome);

  // Filesystem boundary — the `/events` subscribe (and cwd validation) call
  // `getBoundary()`, which throws until this runs. Scope it to the sandbox ROOT
  // (the parent of `dorkHome`, which also holds the project cwd) so a turn's cwd
  // validates while nothing outside the sandbox is reachable.
  await initBoundary(path.dirname(dorkHome));

  // Consolidated DB + migrations, scoped to the sandbox.
  const db: Db = createDb(path.join(dorkHome, 'dork.db'));
  runMigrations(db);
  // The agent id fold reads this install's id (DOR-5604).
  await foldAgentIds(undefined, { db, dorkHome });

  // The log-backed turn path (test-mode IS log-backed) persists + hydrates
  // through the durable session-event store and the registry's DB handle.
  setSessionEventStore(new SessionEventStore(db));
  // Staged words fold into the next dispatch on test-mode too, and the receipt
  // for them is durable, so the hold behind it is (DOR-1324).
  setStagedContextStore(new StagedContextStore(db));
  runtimeRegistry.setDb(db);
  // A rekey's space rows move by its chat_rekeyed record, and the session-list
  // stream reads who may hear about a session from the space side, as in `start()`.
  wireChatRekey(db);
  wireSessionListSpaceView();
  setChatTurnRecordDb(db);
  // Whether each chat's latest turn read outside words, so a restart cannot clear it (DOR-4148).
  setOutsideWordsDb(db);
  // Reads the "Outside text" switch let through, so a restart cannot clear them (fewer asks §7.1).
  setSwitchReadsDb(db);
  // Every place a chat ever took outside words from, so a restart cannot clear it.
  setEverOutsideDb(db);
  // Who started the chain each chat's latest turn belongs to, so a restart keeps it (DOR-5645).
  wireChainOrigins(db);
  // Whether each chat may follow its agent's level up at a turn's start (DOR-3175).
  setChatRiseFacts(createChatRiseFacts(db));

  // **Agent identity, because a rooms case has to be able to act AS an agent.**
  // `POST /api/test/agent-token` mints through this service, and an eval that
  // drives `post_to_room` presents the token it hands back — without it the
  // route answers 503 and the case cannot reach the mechanism it is about
  // (spec `tool-only-room-replies` §D13). Scoped to the sandbox DB like
  // everything else here.
  initAgentIdentityService(db);
  wireProcessTokenPort();

  // Register the deterministic TestModeRuntime as default — a dynamic import so
  // it never enters a production module graph (the guard index.ts uses too).
  const [{ TestModeRuntime }, { composeScenarioWorld }] = await Promise.all([
    import('./services/runtimes/test-mode/test-mode-runtime.js'),
    import('./startup/test-composition/scenario-world.js'),
  ]);
  // The computer's pause set, filled before any runtime or dispatcher starts (C17, fail closed).
  holdPausesHere(pauseEntries(db));
  wireTurnHeld();
  // Every turn holds its run's rules object, or is refused (C2): the same wiring boot runs.
  wireTurnRules();
  // The space side's half of a turn, before any runtime registers: unfilled, every send is refused.
  wireSpaceTurns();
  requireSpaceTurns();
  const testRuntime = new TestModeRuntime();
  testRuntime.useScenarioWorld(composeScenarioWorld());
  runtimeRegistry.register(testRuntime);
  runtimeRegistry.setDefault('test-mode');

  // Mesh, then rooms. A room resolves an agent through the mesh cache
  // (`agents.project_path`), so an agent an eval seeded on disk is invisible to
  // `POST /api/rooms/:id/members` until this reconcile adopts it — which is
  // what lets a rooms eval seed the SAME way on both tiers: write the manifest
  // under `<DORK_HOME>/agents/<slug>/` and let the server find it, exactly as
  // `start()` does.
  const agentsHomeDir = path.join(dorkHome, 'agents');
  // Created before the reconcile so a sandbox with no agents in it does not warn
  // on every boot: the scanner logs an ENOENT for a missing agents home, which
  // is noise on the eval runs that seat no agents and a distraction on the ones
  // that do. `start()` never sees it because `ensureDorkBot()` has already made
  // the directory by the time it reconciles.
  await mkdir(agentsHomeDir, { recursive: true });
  const mesh = new MeshCore({ db, agentsHomeDir, logger });
  await mesh.reconcileOnStartup();

  wireMembers();

  // The rooms graph. `/api/rooms` is mounted unconditionally,
  // so without this every room route answers 500 ("RoomService not initialized")
  // — including the SSE stream a rooms eval collects.
  const rooms = createRoomSubsystem({ db, recentChats });
  wireChatReads();
  setRoomService(rooms.service);
  setRoomInternals(rooms.bridges, rooms.authors);
  setRoomAttachmentStores({
    attachments: new LocalRoomAttachmentStore(dorkHome),
    rows: rooms.attachments,
  });

  // **The run record and the turn port, as in `start()`.** A message from the
  // chat box starts its turn through the port (T6c), so a driven turn takes
  // the path it takes on a running server: saved as a run, admitted, handed to
  // this computer's face over the dispatcher. Wakes go through it too (T7,
  // DOR-5215): without it the `widget-round-trip` click is saved nowhere and
  // its turn never comes.
  installRunRecord(db, {
    epoch: ulid(),
    agentHome: () => (agentId) => mesh.getProjectPath(agentId),
    admission: {
      admission: {
        pausedAgent: (agentId, cwd, sessionId) =>
          agentPause()?.pausedAgentOfStart(agentId, cwd, sessionId, () => undefined),
        machineFull: isAgentLaunchCapFull,
      },
    },
  });
  // A one-on-one chat's targeted canvas writes close when its run ends, as in `start()`.
  const harnessTurns = turnPort();
  if (!harnessTurns) throw new Error('Harness: the run record did not install.');
  finishTargetedTurnsAtRunEnd(harnessTurns, rooms.service.canvas);
  // A held room trigger is a waiting run, as in `start()` (T10b, DOR-5221): the
  // rooms build its turn when the port lets it go, and their slots are the seat
  // admission asks. Without it no message in a room can start an agent's turn.
  const record = getRunRecord();
  if (!record) throw new Error('Harness: the run record did not install.');
  const roomLine = rooms.service.connectTurnLine(record.line);
  setRoomSlotSeat(roomLine.slots);
  // The door a room's turns start through (T10), as `core-stores.ts` sets it in `start()`.
  setRoomTurnDoor({
    handOver: (input, handOpts) =>
      handOverTurn(input, handOpts) ??
      Promise.reject(new Error('DorkOS is still starting. The room will try again.')),
    watchSessionEvents: (runId, hear, ended) =>
      turnPort()?.watchSessionEvents(runId, hear, ended) ?? (() => undefined),
    stopTurn: (runId) => turnPort()?.stopTurn(runId) ?? Promise.resolve(undefined),
    withdraw: (runId, why) => turnPort()?.withdraw(runId, why) ?? false,
    waitsOnPerson: (runId) => turnPort()?.waitsOnPerson(runId) ?? false,
  });
  // The record writers' ports, then a sink for each kind a producer reports, before any turn
  // starts (R4), as `core-stores.ts` does in `start()`.
  wireRecordPorts(db, () => mesh);
  // The registry answers the computer's launch reads (T17c), as in `start()`; without it every
  // read falls back to its most cautious answer and quietly changes room and file evals.
  setComputerTurnPort(
    createComputerTurnPort({
      meshCore: () => mesh,
      roomSessionPlace: () => undefined,
      registry: runtimeRegistry,
      // A room's turn launches on its own path (T10), as in `start()`
      // (`session-services.ts`): without it a room turn has no way to launch.
      roomLaunch: {
        runtimes: runtimeRegistry,
        runtimeTypeOf: resolveTurnRuntimeType,
        continuedRoomRunIsCurrent: (tx, request) =>
          continuedRoomRunIsCurrent(tx, getRunRecord()?.store, request),
      },
    })
  );
  setComputerReads(getComputerTurnPort);
  startRunEffects();

  const admission = new MainRequestAdmission();

  // **The capability invoke route, with the rooms domain on it.** The Hono
  // `/api` app mounts `POST /api/capabilities/:id/invoke` (and the catalog)
  // only when it is handed a registry, which `start()` composes — so without
  // this there was no way to reach `post_to_room` at all on this boot, and a
  // rooms eval about the flip could only assert what the room did with a turn's
  // TEXT.
  //
  // The config doors ride the same mount: `PATCH /api/config` is a capability
  // (DOR-4978), and the burst case sets its gathering window through it.
  //
  // Deliberately those two and nothing else: every other bag
  // `composeDorkOsCapabilityRegistry` takes is optional, and a harness that
  // composed the marketplace or the connectors would be wiring surfaces no eval
  // drives. The tier gate is left UNARMED, which is the safe direction — until
  // `initCapabilityTierGate` runs it refuses destructive invocations rather than
  // allowing them, and both rooms writes are `act`.
  const capabilities = composeDorkOsCapabilityRegistry({
    logger,
    roomDeps: { rooms: rooms.service },
    defaultAgentDeps: configDoorDeps,
  });
  // The account-decision bar's policy, as boot hands it to the doors (`core-routes.ts`):
  // the document metrics (`debug.doc_channel_metrics`) declare that bar, and the mount
  // refuses to compose a barred capability without it (DOR-4978).
  const installationId = await getOrCreateInstanceId(dorkHome);
  const capabilityPorts = {
    accountDecision: {
      resolveOwner: () => ({ kind: 'local_install', installationId }) as const,
      loginEnabled: personSessionRequired,
    },
    // No connection store is opened here, so there is nothing to refuse for.
    prechecks: { 'connector-store': () => undefined },
  };

  // **The test-control routes, mounted by handing them their deps.**
  // `env.ts` validates the environment ONCE at module load, so a gate on
  // `DORKOS_TEST_RUNTIME` reads whatever it was when the server's module graph
  // was first imported — which, in the eval harness, is before the runner sets
  // it (the CLI loads the suite, and the suite imports `@dorkos/server`
  // subpaths, at startup). The visible symptom was `/api/test/scenario`
  // answering 404 on a server that IS running the test-mode runtime, so a rooms
  // case could not hold a turn open long enough to stop it.
  //
  // This boot needs no env var to know the answer: it registers
  // `TestModeRuntime` itself, unconditionally, so these routes belong on it by
  // construction (`http/hono-api.ts` mounts them once either way).

  return {
    listener: frontDoorListener(
      composeFrontDoor(admission, {
        // The session routes read the registry. `POST /api/test/seed-agent`
        // gets it too; harness cases seed on disk instead, but a route that
        // answers 500 for a missing registry is worse than one wired.
        sessions: {
          meshCore: mesh,
          turns: { handOver: (input) => handOverTurn(input), port: turnPort },
        },
        capabilities,
        capabilityPorts,
        onboarding: { meshCore: () => mesh },
        testControl: { meshCore: () => mesh },
      })
    ),
    dispose: () => {
      setRoomTurnDoor(undefined);
      roomLine.disconnect();
      setRoomSlotSeat(undefined);
      uninstallRunRecord();
      setComputerTurnPort(undefined);
      // Close the underlying better-sqlite3 handle so the sandbox teardown can
      // remove the db (and its WAL sidecars) without a lingering open descriptor.
      db.$client.close();
    },
  };
}
