/**
 * What `createRunRecord` (`index.ts`) is built from: this boot, what
 * the outbox's handlers need, and the sources each part of the run record
 * reads. Its own file so `index.ts` stays under its line limit.
 *
 * @module services/runs/record-setup/run-record-options
 */
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import type { EffectHandlerDeps } from '../effects/handlers/index.js';
import type { RemoteStartDeps } from '../effects/handlers/start-remote.js';
import type { StartTurnDeps } from '../effects/handlers/start-turn.js';
import type { RecoveryReads } from '../recovery/run-recovery.js';
import type { RoomSlotSeat } from '../room-admission.js';
import type { RunBootOptions } from '../run-types.js';
import type { SpaceTurnPort, SpaceTurnPortDeps } from '../turn-port.js';

/** What `createRunRecord` and `installRunRecord` need. */
export interface RunRecordOptions extends RunBootOptions {
  /**
   * Whether this process holds a run's owner; defaults to the turn code's own
   * record of it (`isRunHeld`).
   */
  ownerHolds?: (runId: string) => boolean;
  /** What the outbox's handlers need from the rest of the server. */
  handlers?: EffectHandlerDeps;
  /** The computer face the `start_turn` handler calls; defaults to the one startup wired. */
  computer?: () => ComputerTurnPort | undefined;
  /** Mesh's answer for an agent's home, read at call time; absent until Mesh runs. */
  agentHome?: () => ((agentId: string) => string | undefined) | undefined;
  /**
   * Admission's sources (startup passes the pause service's answer) and, in
   * tests, admission itself (§3.5).
   */
  admission?: Partial<Pick<StartTurnDeps, 'admission' | 'admit'>>;
  /** A lifted pause, heard so the runs it held go at once (`AgentPauseService.onResumed`). */
  onResumed?: (listener: () => void) => () => void;
  /**
   * The rooms domain's slots (T10b, §3.10), read when admission asks about a
   * room run. Absent where no rooms domain is wired.
   */
  roomSlots?: () => RoomSlotSeat | undefined;
  /** A person's move's saved seed, taken with the chat's first message (`SpaceTurnPortDeps.takeSeed`). */
  takeSeed?: SpaceTurnPortDeps['takeSeed'];
  /** A cancelled first message's seed, put back (`SpaceTurnPortDeps.returnSeed`). */
  returnSeed?: SpaceTurnPortDeps['returnSeed'];
  /** Whether a run's sender may no longer send (`SpaceTurnPortDeps.callerRevoked`). */
  callerRevoked?: SpaceTurnPortDeps['callerRevoked'];
  /** What recovery reads of runtimes, chats and rooms (§7.2, §7.3); startup passes the answers. */
  recovery?: RecoveryReads;
  /**
   * Where runs of agents placed on another computer go (`space-computer-contract`
   * W15). Absent, every run stays on this Mac.
   */
  remote?: RemoteStartDeps;
  /** Hears every run's committed changes, from the record's first moment (`SpaceTurnPort.watch`). */
  heard?: Parameters<SpaceTurnPort['watch']>[0];
}
