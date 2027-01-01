/**
 * A room seat's new chat after its agent moved to another computer (spec
 * `space-computer-contract` §9; step W20). A chat never follows its agent, so
 * the seat gets a fresh one, which starts where the agent is.
 *
 * The move is one write: the new chat's row with its level, the old chat's
 * records, the seat, what remembers the old chat's seat, the audit row and
 * whatever the caller adds. Any part that fails undoes them all.
 *
 * @module startup/computers/moved-chats/room-seat-places
 */
import { randomUUID } from 'node:crypto';
import { inArray, sessionMetadata, type Db, type DbTransaction } from '@dorkos/db';
import type { RuntimeCapabilities, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import {
  READ_ONLY_LEVEL,
  clampModeToCeiling,
  isNoLooserThan,
  levelOfMode,
  strictestTrustModeId,
  stricterLevel,
  type DeclaredModes,
} from '@dorkos/shared/permission-semantics';
import { forwardedRuntimeOf } from '@dorkos/shared/wire/reads';
import {
  carrySessionMarks,
  writeMovedSeatRecord,
} from '../../../services/core/turn-power/seat-marks.js';
import { SYSTEM_ACCOUNT_ID } from '../../../services/record/audit/account-ids.js';
import { appendAuditRow } from '../../../services/record/audit/audit-append.js';
import type {
  PlacedSeat,
  RoomSeatPlaces,
  SeatPlace,
} from '../../../services/rooms/reseat/seat-places.js';
import type { RoomStore } from '../../../services/rooms/room-store.js';
import { readRoomSeatSession } from '../../../services/rooms/session-bindings/room-seat-birth.js';
import {
  remoteTargetOf,
  type RemoteTargetSources,
} from '../../../services/runs/remote-runs/remote-target.js';
import { resolveAgentLaunchLevel } from '../../../services/session/resolution/agent-launch-level.js';
import { everyIdOf } from '../../../services/session/resolution/session-key-registry.js';
import { remoteTargetsNow } from '../remote-hand-over.js';
import { chatMarksKept } from '../remote-chat-marks.js';
import { registeredCapabilities } from '../remote-level.js';
import { strictestModeOf, type ModesOf } from './chat-mode-level.js';

/** The agent list's half this reads. */
interface AgentList {
  get(agentId: string): { readonly runtime: string } | undefined;
  getProjectPath(agentId: string): string | undefined;
}

/** What {@link createRoomSeatPlaces} reads and writes through. */
export interface RoomSeatPlacesDeps {
  readonly db: Db;
  readonly store: Pick<RoomStore, 'rebindRoomSession' | 'sessionLedger'>;
  /** The agent list, or `undefined` until it is loaded after a restart. */
  agents(): AgentList | undefined;
  /** What the target rule reads; `undefined` while no hand-over is composed. */
  readonly sources?: () => RemoteTargetSources | undefined;
  /** A runtime's declared capabilities; the runtime registry's by default. */
  readonly capabilitiesOf?: (type: string) => RuntimeCapabilities | undefined;
  /** The agent's level on a runtime; the server's own reader by default. */
  readonly readLevel?: typeof resolveAgentLaunchLevel;
}

/** The mode a new chat is saved with. */
interface StartingMode {
  readonly mode: string;
  /** Kept as a person's own choice, which the agent's level never raises. */
  readonly byPerson: boolean | null;
}

/** The agent's own level on the runtime the new chat starts on; `null` when it cannot be read. */
interface AgentLevel {
  readonly mode: string | undefined;
  readonly level: TurnPermissionLevel;
}

type ChatRow = typeof sessionMetadata.$inferSelect;

/**
 * Build {@link RoomSeatPlaces}.
 *
 * @param deps - The database, the rooms' store, the agent list and the placements.
 */
export function createRoomSeatPlaces(deps: RoomSeatPlacesDeps): RoomSeatPlaces {
  const sources = deps.sources ?? remoteTargetsNow;
  const capabilitiesOf = deps.capabilitiesOf ?? registeredCapabilities;
  const modesOf: ModesOf = (type) => capabilitiesOf(type)?.permissionModes;

  const placeOf = ({ sessionId, agentId }: PlacedSeat): SeatPlace => {
    const from = sources();
    if (!from) return 'takes_turns';
    const ids = everyIdOf(sessionId);
    const loaded = deps.agents() !== undefined;
    // Whose chat it is can't be told until the agents are read after a restart.
    if (!loaded && ids.every((id) => (agentId ?? from.agentOfChat(id)) === undefined)) {
      return ids.some((id) => from.bindingOf(id)) ? { wait: 'computer_not_ready' } : 'takes_turns';
    }
    const targets = ids.map((id) => remoteTargetOf(from, id, agentId));
    const waits = targets.flatMap((target) => (target.kind === 'wait' ? [target] : []));
    if (waits.some(({ stays }) => stays)) return loaded ? 'left' : { wait: 'computer_not_ready' };
    const moving = waits.some(({ wait }) => wait === 'moving' || wait === 'bound_elsewhere');
    return moving ? { wait: 'moving' } : 'takes_turns';
  };

  /** The agent a move is for, as the list names it now. */
  const agentOf = (agentId: string | undefined) => {
    const runtime = agentId === undefined ? undefined : deps.agents()?.get(agentId)?.runtime;
    const path = agentId === undefined ? undefined : deps.agents()?.getProjectPath(agentId);
    return agentId !== undefined && runtime && path ? { agentId, runtime, path } : undefined;
  };

  return {
    placeOf,
    async prepareMove(seat) {
      const agentId = seat.agentId ?? sources()?.agentOfChat(seat.sessionId);
      const agent = agentOf(agentId);
      if (!agent) throw new Error('The seat’s agent could not be found.');
      const capabilities = capabilitiesOf(agent.runtime);
      const declared = capabilities?.permissionModes;
      if (!declared || declared.values.length === 0) {
        throw new Error('The agent’s runtime declares no modes here.');
      }
      const level = await agentLevelOf(
        deps.readLevel ?? resolveAgentLaunchLevel,
        agent.path,
        capabilities!
      );
      return (also) =>
        deps.db.transaction(
          (tx) => {
            if (placeOf(seat) !== 'left') return null;
            if (agentOf(agentId)?.runtime !== agent.runtime) return null;
            const holds = readRoomSeatSession(tx, seat.roomId, seat.authorId);
            if (holds === null) throw new Error('The seat is gone.');
            if (holds !== seat.sessionId) return null;
            const rows = chatRows(tx, seat.sessionId);
            const old = strictestModeOf(deps.db, [seat.sessionId], modesOf);
            const starts = startingMode(modesOf, declared, agent.runtime, rows, old, level);
            const newSessionId = randomUUID();
            // The records below copy what the old row says; this, what its last run does.
            const held = chatMarksKept(seat.sessionId).outsider === true;
            writeNewChat(tx, newSessionId, agent, rows, starts, held);
            writeMovedSeatRecord(tx, seat.sessionId, newSessionId, { bridgedSender: 'leave' });
            // Marks in memory only add up, and a move undone leaves an id nobody ever uses.
            carrySessionMarks(seat.sessionId, newSessionId);
            const { store } = deps;
            if (!store.rebindRoomSession(seat.roomId, seat.authorId, newSessionId)) {
              throw new Error('The room would not move this seat to its new chat.');
            }
            store.sessionLedger.recordSeatMove(seat.sessionId, seat.roomId, seat.authorId);
            recordMove(tx, { ...seat, agentId: agent.agentId, newSessionId }, rows, starts);
            also(newSessionId);
            return newSessionId;
          },
          { behavior: 'immediate' }
        );
    },
  };
}

/** The agent's level on the runtime the new chat starts on, or `null` when it cannot be read. */
async function agentLevelOf(
  read: typeof resolveAgentLaunchLevel,
  agentPath: string,
  capabilities: RuntimeCapabilities
): Promise<AgentLevel | null> {
  try {
    const { stop, mode } = await read({ agentPath, capabilities });
    if (mode === undefined && stop !== null) return null;
    const modes = capabilities.permissionModes;
    const level = levelOfMode(modes, mode ?? modes.default);
    return level ? { mode: mode ?? modes.default, level } : null;
  } catch {
    return null;
  }
}

/** Every row the chat is kept under. */
function chatRows(tx: DbTransaction, sessionId: string): ChatRow[] {
  return tx
    .select()
    .from(sessionMetadata)
    .where(inArray(sessionMetadata.sessionId, everyIdOf(sessionId)))
    .all();
}

/** The runtime a row's chat ran on, wherever that was. */
function runtimeOf(row: ChatRow): string | null {
  return row.runtime && (forwardedRuntimeOf(row.runtime)?.runtimeType ?? row.runtime);
}

/**
 * The mode the new chat starts at, by an id its runtime declares: no looser
 * than the old chat's, nor than the agent's level now. What cannot be read
 * counts as the strictest mode there is, kept as a person's own choice, so
 * nothing raises it later.
 */
function startingMode(
  modesOf: ModesOf,
  declared: DeclaredModes,
  runtime: string,
  rows: readonly ChatRow[],
  old: TurnPermissionLevel | undefined,
  agent: AgentLevel | null
): StartingMode {
  const strictest = (): StartingMode => {
    const mode = strictestTrustModeId(declared);
    if (mode === undefined) throw new Error('The agent’s runtime declares no mode to start at.');
    return { mode, byPerson: true };
  };
  const unread = rows.some((row) => {
    const modes = modesOf(runtimeOf(row) ?? '');
    return row.permissionMode !== null && !(modes && levelOfMode(modes, row.permissionMode));
  });
  if (rows.length === 0 || agent === null || unread) return strictest();
  const held = old ? stricterLevel(old, agent.level) : agent.level;
  const own = rows.find((row) => row.permissionMode !== null && runtimeOf(row) === runtime);
  const from = own?.permissionMode ?? agent.mode;
  const mode = from === undefined ? undefined : clampModeToCeiling(declared, from, held);
  const level = levelOfMode(declared, mode);
  if (mode === undefined || !level || !isNoLooserThan(held, level)) return strictest();
  return { mode, byPerson: rows.some((row) => row.permissionModeByPerson === true) ? true : null };
}

/** Save the new chat with its level, its agent, and the old chat's model choices on the same runtime. */
function writeNewChat(
  tx: DbTransaction,
  sessionId: string,
  agent: { runtime: string; path: string },
  rows: readonly ChatRow[],
  starts: StartingMode,
  held: boolean
): void {
  const same = rows.find((row) => runtimeOf(row) === agent.runtime);
  tx.insert(sessionMetadata)
    .values({
      sessionId,
      // It has not started, so nothing has said where it runs.
      runtime: null,
      agentPath: agent.path,
      createdAt: new Date().toISOString(),
      permissionMode: starts.mode,
      permissionModeByPerson: starts.byPerson,
      model: same?.model ?? null,
      effort: same?.effort ?? null,
      fastMode: same?.fastMode ?? null,
      lastTurnHeld: held ? true : null,
    })
    .run();
}

/** The move's audit row. */
function recordMove(
  tx: DbTransaction,
  move: PlacedSeat & { agentId: string; newSessionId: string },
  rows: readonly ChatRow[],
  starts: StartingMode
): void {
  const before = rows.find((row) => row.permissionMode !== null)?.permissionMode ?? null;
  appendAuditRow(tx, {
    actor: { accountId: SYSTEM_ACCOUNT_ID, kind: 'system', name: 'DorkOS' },
    source: { surface: 'system', sessionId: move.newSessionId },
    action: 'rooms.seat_moved',
    operation: 'modify',
    target: { type: 'agent', id: move.agentId, containerId: move.roomId },
    outcome: 'ok',
    change: [
      { field: 'chat', before: move.sessionId, after: move.newSessionId },
      { field: 'permissionMode', before, after: starts.mode },
    ],
    reason: 'The agent moved to another computer.',
    summary: 'Gave an agent a new chat in a room, because it moved to another computer.',
  });
}
