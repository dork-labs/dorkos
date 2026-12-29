/**
 * A move to another account starts its new chat through the turn port (spec
 * `turns-survive-restarts` §3.9, T6e, DOR-5511).
 *
 * - **A person's move** is a person's own start (`personsOwnStart`): it never
 *   counts toward the launch cap and is handed over or refused, with today's
 *   answers, the account refusal among them.
 * - **The automatic move** (and any move a person did not ask for) is
 *   `unattended`. **It does not wait**: on `waiting`, for any reason, it takes
 *   its run back (`withdraw`) and the move goes to the person, as it did at a
 *   full cap. If the launch has already begun, the move goes on as handed,
 *   and the new chat's id is read from the run once it starts.
 * - **The reservation** settles when the run ends (the port's `watch`), never
 *   through a callback across the port, and is re-keyed when the run's chat
 *   id differs from the one asked for.
 *
 * Only a test server, built with no port, takes the launch path directly
 * (DOR-5523 removes that path). Turn code: the port is handed in by its
 * caller, never imported.
 *
 * @module services/session/fleet/carry-over-launch
 */
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import type { MeshCore } from '@dorkos/mesh';
import { dispatchSessionMessage, isSessionLaunchRefusal } from '../launch/launch-session.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import { CarryOverError } from './carry-over-error.js';

/** A run, as a move reads it from the port. */
interface MoveRun {
  id: string;
  status: string;
  /** The chat it is kept under now (a new chat's canonical id once it binds). */
  sessionId: string;
}

/** The turn port's space face, as a move reads it. */
export interface MoveRunPort {
  /** Take back a run that has not begun; false once its launch began. */
  withdraw(runId: string, why: string): boolean;
  /** One run by id. */
  get(runId: string): MoveRun | undefined;
  /** Hear a run's committed status changes. */
  watch(hear: (run: MoveRun) => void, filter?: { runId: string }): () => void;
}

/** The turn port, as the continue route and the automatic handoff hand it in. */
export interface CarryOverTurns {
  /** Save a run and hand it over now; `undefined` before the run record is wired. */
  handOver: (input: StartTurnInput) => Promise<HandOverNowAnswer> | undefined;
  /** The space face; `undefined` before the run record is wired. */
  port: () => MoveRunPort | undefined;
  /**
   * The computer a chat stays on after its agent left it (W18), as the chat's
   * read says it; `undefined` when the chat can take a turn. Absent on a bare server.
   */
  staysOn?: (sessionId: string) => SessionStaysOn | undefined;
}

/**
 * The launch path refused the move's account for the folder's project, as
 * the turn port carries that refusal: plain fields, the project by name only.
 */
export class CarriedAccountRefusal extends Error {
  /**
   * Build the refusal.
   *
   * @param accountId - The account refused, or null when none was eligible.
   * @param project - The project, by name, or null for no project.
   * @param message - The launch path's own sentence.
   */
  constructor(
    readonly accountId: string | null,
    readonly project: { name: string } | null,
    message: string
  ) {
    super(message);
    this.name = 'CarriedAccountRefusal';
  }
}

/**
 * A move's start-work reservation, as the move tells it how its run went.
 *
 * @internal Exported for testing.
 */
export interface MoveReservation {
  /** The run ended: the reservation is done. */
  settle(): void;
  /** The new chat's canonical id differs from the one minted. */
  rekey(sessionId: string): void;
}

/** Run statuses after which a run holds no slot and no reservation. */
const RUN_DONE = new Set(['ended', 'settled', 'cancelled', 'superseded']);

/** What starting the move's new chat needs. */
export interface CarriedTurn {
  /** The new chat's id, minted by the move. */
  newId: string;
  /** Whether a person asked for the move. */
  byPerson: boolean;
  /** The first message and its background seed. */
  prompt: string;
  seedContext: string;
  cwd: string;
  runtime: string;
  /** The account, when the target runtime keeps accounts. */
  account?: string;
  /** The agent, by Mesh id and home, when Mesh still knows it. */
  agent?: { id: string; path: string };
  /** The new chat's first turn's ceiling, when it has one. */
  permissionCeiling?: TurnPermissionCeiling;
  reservation: MoveReservation | null;
  /** Release the provisional move only on a conclusive refusal or withdrawal. */
  onNotStarted?: () => void;
  launch: {
    meshCore: MeshCore | undefined;
    roomSessionPlace: RoomSessionPlacePort | undefined;
    turns?: CarryOverTurns;
  };
}

/** The sentence for a move whose new chat did not start. */
const NOT_STARTED = 'The new chat couldn’t start, so the work didn’t move.';

/**
 * Start the move's new chat and answer its canonical id.
 *
 * @param turn - The new chat, its words and who asked.
 * @returns The new chat's canonical id.
 * @throws {CarryOverError} When the new chat did not start.
 * @throws {CarriedAccountRefusal} When the account may not work in the folder's project.
 */
export async function startCarriedTurn(turn: CarriedTurn): Promise<string> {
  // The space face first: the hand-over and the face come from the same run
  // record, so with no face there is no hand-over either, and the move takes
  // the direct path. With one, a run that waits can always be taken back.
  let port: MoveRunPort | undefined;
  try {
    port = turn.launch.turns?.port();
  } catch (err) {
    turn.onNotStarted?.();
    throw err;
  }
  const handed =
    port &&
    turn.launch.turns?.handOver({
      sessionId: turn.newId,
      content: turn.prompt,
      origin: { kind: 'account-handoff' },
      tier: 'owner',
      cwd: turn.cwd,
      runtime: turn.runtime,
      seedContext: turn.seedContext,
      ...(turn.account !== undefined ? { accountHint: turn.account } : {}),
      ...(turn.agent ? { agentId: turn.agent.id } : {}),
      ...(turn.permissionCeiling !== undefined
        ? { permissionCeiling: turn.permissionCeiling }
        : {}),
      // Nobody is watching a move a person did not ask for: it runs like a
      // timer-fired schedule, and counts toward the cap (`personsOwnStart`).
      ...(turn.byPerson ? {} : { unattended: true as const }),
    });
  if (!port || !handed) return startDirectly(turn);
  const answer = await handed;
  if (answer.kind === 'refused') {
    turn.onNotStarted?.();
    throw refusalOf(answer);
  }
  if (answer.kind === 'waiting' && !turn.byPerson) {
    // The automatic move does not wait (§3.9): the person decides instead.
    if (port.withdraw(answer.runId, 'account_move_waiting')) {
      turn.onNotStarted?.();
      throw new CarryOverError(409, 'NOT_STARTED', NOT_STARTED);
    }
    // The launch had begun: it goes on as handed.
    const sessionId = await startedChatOf(port, answer.runId);
    settleWithRun(port, answer.runId, turn.reservation, turn.newId, sessionId);
    return sessionId;
  }
  const sessionId =
    (answer.kind === 'handed' ? answer.receipt?.canonicalId : undefined) ?? turn.newId;
  settleWithRun(port, answer.runId, turn.reservation, turn.newId, sessionId);
  return sessionId;
}

/** The refusal a move throws for the port's. */
function refusalOf(answer: Extract<HandOverNowAnswer, { kind: 'refused' }>): Error {
  const refusal = answer.refusal;
  if (refusal?.account) {
    const { projectName, accountId } = refusal.account;
    return new CarriedAccountRefusal(
      accountId,
      projectName === null ? null : { name: projectName },
      refusal.message
    );
  }
  return new CarryOverError(409, refusal?.code ?? answer.reason, refusal?.message ?? NOT_STARTED);
}

/** The chat a run whose launch began starts in, once it leaves `queued`. */
function startedChatOf(port: MoveRunPort, runId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const decide = (run: MoveRun | undefined): boolean => {
      if (!run || run.status === 'queued') return false;
      if (run.status === 'cancelled' || run.status === 'superseded') {
        reject(new CarryOverError(409, 'NOT_STARTED', NOT_STARTED));
      } else {
        resolve(run.sessionId);
      }
      return true;
    };
    const stop = port.watch(
      (run) => {
        if (decide(run)) stop();
      },
      { runId }
    );
    if (decide(port.get(runId))) stop();
  });
}

/**
 * Settle the move's reservation when its run ends, and re-key it when the
 * run's chat id differs from the one the move minted.
 */
function settleWithRun(
  port: MoveRunPort,
  runId: string,
  reservation: MoveReservation | null,
  newId: string,
  sessionId: string
): void {
  if (!reservation) return;
  if (sessionId !== newId) reservation.rekey(sessionId);
  let settled = false;
  const settle = (run: MoveRun | undefined): boolean => {
    if (settled || !run || !RUN_DONE.has(run.status)) return settled;
    settled = true;
    reservation.settle();
    return true;
  };
  const stop = port.watch(
    (run) => {
      if (settle(run)) stop();
    },
    { runId }
  );
  if (settle(port.get(runId))) stop();
}

/** A test server's move, built with no port: the launch path, called directly. */
async function startDirectly(turn: CarriedTurn): Promise<string> {
  const result = await dispatchSessionMessage({
    origin: { kind: 'account-handoff' },
    sessionId: turn.newId,
    request: {
      content: turn.prompt,
      cwd: turn.cwd,
      runtime: turn.runtime,
      ...(turn.account !== undefined ? { account: turn.account } : {}),
      seedContext: turn.seedContext,
      ...(turn.agent ? { agentPath: turn.agent.path } : {}),
    },
    clientId: 'account-handoff',
    meshCore: turn.launch.meshCore,
    roomSessionPlace: turn.launch.roomSessionPlace,
    ...(turn.byPerson ? {} : { unattended: true }),
    ...(turn.reservation ? { onSettled: () => turn.reservation?.settle() } : {}),
    ...(turn.permissionCeiling !== undefined ? { permissionCeiling: turn.permissionCeiling } : {}),
  });
  if (isSessionLaunchRefusal(result)) {
    turn.onNotStarted?.();
    if (result.accountError) throw result.accountError;
    throw new CarryOverError(409, result.refused, result.message);
  }
  if (!result.accepted || !result.canonicalId) {
    if (result.accepted === false) turn.onNotStarted?.();
    throw new CarryOverError(409, 'NOT_STARTED', NOT_STARTED);
  }
  if (result.canonicalId !== turn.newId) turn.reservation?.rekey(result.canonicalId);
  return result.canonicalId;
}
