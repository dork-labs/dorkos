/**
 * A room turn door for unit tests with no run record: the space face's
 * `handOverTurn` reduced to the one call it makes of this Mac's computer face
 * for a room's run (`launchRoomTurn`), so a suite that drives the production
 * room runner reaches the real room launch and dispatcher without saving runs.
 * The record's own half is proven in `runs/__tests__/room-turns-through-port.test.ts`.
 *
 * @module services/rooms/tests/room-door-fixture
 */
import { wireOriginOf, type StartTurnInput, type TurnStartRequest } from '@dorkos/shared/turn-port';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { resolveTurnRuntimeType } from '../../runtimes/shared/resolve-agent-runtime-type.js';
import { setTurnPreparer } from '../../session/turn-port/preparers.js';
import { launchRoomTurn, type RoomLaunchDeps } from '../../session/turn-port/room-launch.js';
import {
  runTurnWaitsOnPerson,
  stopRunTurn,
  watchRunSessionEvents,
} from '../../session/turn-port/run-events.js';
import { createSessionRoomTurnRunner, type RoomTurnRunnerOptions } from '../room-turn-runner.js';
import type { RoomTurnDoor } from '../turn-door/door.js';
import { ulid } from 'ulidx';
import type { Db } from '@dorkos/db';
import type { ComputerTurnPort, HandOverResult } from '../../session/turn-port/index.js';
import {
  getRunRecord,
  installRunRecord,
  setRoomSlotSeat,
  uninstallRunRecord,
} from '../../runs/index.js';
import type { RoomService } from '../room-service.js';
import { runRoomFilesStep } from '../turn-door/room-files.js';
// A room turn's relay-triggered settings ask the computer (T17c): the real reads, for each test.
import '../../runs/__tests__/real-computer-reads.setup.js';

/** The plain request the space face would build for a room's run. */
export function roomRequestOf(input: StartTurnInput, runId: string): TurnStartRequest {
  const { accountHint, endIfBusy: _endIfBusy, sourceRef: _s, notAfter: _n, ...fields } = input;
  return {
    ...fields,
    runId,
    attempt: 1,
    wireOrigin: wireOriginOf(input.origin),
    ...(accountHint !== undefined ? { accountRef: accountHint } : {}),
  };
}

/**
 * Build the door.
 *
 * @param deps - The registry and runtime ladder; the process's own by default,
 *   so a suite that replaces the registry module drives its double.
 */
export function directRoomTurnDoor(
  deps: RoomLaunchDeps = { runtimes: runtimeRegistry, runtimeTypeOf: resolveTurnRuntimeType }
): RoomTurnDoor & { started: TurnStartRequest[] } {
  const started: TurnStartRequest[] = [];
  // As startup registers it: the room's worktree refresh, run when the turn launches.
  setTurnPreparer('room-files', (preparation, sessionId) =>
    runRoomFilesStep(preparation, sessionId)
  );
  return {
    started,
    async handOver(input, { runId }): Promise<HandOverNowAnswer> {
      const request = roomRequestOf(input, runId);
      started.push(request);
      const handed = await launchRoomTurn(deps, { ...request, room: request.room! });
      if ('accepted' in handed.answer) {
        return { kind: 'handed', runId, ...(handed.receipt ? { receipt: handed.receipt } : {}) };
      }
      return {
        kind: 'refused',
        runId,
        reason: handed.answer.refused,
        ...(handed.refusal ? { refusal: handed.refusal } : {}),
      };
    },
    watchSessionEvents: watchRunSessionEvents,
    stopTurn: async (runId) => stopRunTurn(runId),
    withdraw: () => true,
    waitsOnPerson: runTurnWaitsOnPerson,
  };
}

/**
 * The production room runner over {@link directRoomTurnDoor}: what a suite that
 * drives the real runner without a run record builds.
 *
 * @param options - The runner's own options.
 */
export function directRoomRunner(options: RoomTurnRunnerOptions = {}) {
  return createSessionRoomTurnRunner(options, () => directRoomTurnDoor());
}

/**
 * A run record installed for the process, whose computer face launches a room's
 * turn straight onto the room launch, as {@link directRoomTurnDoor} does: a room
 * trigger is a waiting run (T10b) the worker lets go through it. For a driver
 * that composes the rooms subsystem itself (`createRoomSubsystem`).
 *
 * @param db - The driver's database.
 * @param deps - The room launch's runtimes.
 * @returns Connect a room service to it, and take it down after.
 */
export function directRoomTurnLine(
  db: Db,
  deps: RoomLaunchDeps = { runtimes: runtimeRegistry, runtimeTypeOf: resolveTurnRuntimeType }
): { connect(service: RoomService): void; dispose(): void } {
  setTurnPreparer('room-files', (preparation, sessionId) =>
    runRoomFilesStep(preparation, sessionId)
  );
  const launch = (request: TurnStartRequest): Promise<HandOverResult> =>
    launchRoomTurn(deps, { ...request, room: request.room! });
  const computer: ComputerTurnPort = {
    start: async (request) => (await launch(request)).answer,
    handOver: launch,
    withdraw: () => true,
    holds: () => false,
    removeQueued: () => false,
    stop: async (runId) => stopRunTurn(runId),
    stopBackgroundWork: async () => 'unsupported',
    holdsBackgroundWork: async () => false,
  };
  installRunRecord(db, {
    epoch: ulid(),
    computer: () => computer,
    admission: { admission: { pausedAgent: () => undefined, machineFull: () => false } },
  });
  const record = getRunRecord()!;
  let disconnect: (() => void) | undefined;
  return {
    connect(service) {
      const connected = service.connectTurnLine(record.line);
      disconnect = connected.disconnect;
      setRoomSlotSeat(connected.slots);
      record.rebuildRoomSlots();
      record.worker.start();
    },
    dispose() {
      disconnect?.();
      uninstallRunRecord();
      setRoomSlotSeat(undefined);
    },
  };
}
