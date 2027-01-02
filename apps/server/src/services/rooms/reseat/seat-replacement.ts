/** Shared seat replacement primitive for ordinary moves and narrow failed-seat recovery. */
import { randomUUID } from 'node:crypto';
import { logger } from '../../../lib/logger.js';
import {
  carrySessionMarks,
  carrySummaryMarks,
  writeMovedSeatRecord,
} from '../../core/turn-power/seat-marks.js';
import { RoomError } from '../room-errors.js';
import type { SeatMoveWrite } from '../session-bindings/room-session-ledger.js';
import type { RecoveryBirthContext } from '../../core/runtime-seam/recovery-birth-source.js';
import type { NamedAccount } from '@dorkos/shared/turn-account';
import type { ReseatNoticeReason } from '../notices/notice-copy.js';
import type {
  Seat,
  SeatAccount,
  SeatMoverDeps,
  SeatMove,
  ReseatTrigger,
  PendingLaunch,
} from './seat-mover.js';
import type { RecoveryAuthority, RecoveryLaunchInput } from './required-launch-store.js';

/**
 * A positive historical witness, with current guard revalidation owned by its runtime. The
 * production one is built at startup (`startup/accounts/room-failed-seat-candidate.ts`).
 */
export interface FailedSeatCandidate {
  startSeq: number;
  endSeq: number;
  sourceDispatchId: string;
  authority: RecoveryAuthority;
  currentAllowed(): boolean;
}
/** One immutable replacement plan; recovery retains current admission through publication. */
export interface SeatReplacementPlan {
  trigger: ReseatTrigger;
  by?: string;
  entryId: string | null;
  runtime: string;
  current?: SeatAccount;
  target?: NamedAccount;
  hideAccounts: boolean;
  recovery?: { candidate: FailedSeatCandidate; currentAllowed: () => boolean };
}
/** Prepare existing settings/marks then publish via ordinary rebind or atomic recovery CAS. */
export async function replaceRoomSeat(
  deps: SeatMoverDeps,
  seat: Seat,
  plan: SeatReplacementPlan,
  hooks: {
    seedFor: () => Promise<string | undefined>;
    recordSeatMove: (old: string) => void;
    pending: (launch: PendingLaunch) => void;
  }
): Promise<SeatMove> {
  const newSessionId = deps.newSessionId?.() ?? randomUUID();
  const old = seat.sessionId;
  const recovery = plan.recovery;
  let prepared: { input: RecoveryLaunchInput; birth: RecoveryBirthContext } | undefined;
  if (recovery) {
    if (old === null || !deps.requiredLaunches || !recovery.currentAllowed())
      throw new Error('Recovery admission changed.');
    const input = {
      ...recovery.candidate.authority,
      id: randomUUID(),
      destinationSessionId: newSessionId,
      sourceSessionId: old,
      sourceDispatchId: recovery.candidate.sourceDispatchId,
      startSeq: recovery.candidate.startSeq,
      endSeq: recovery.candidate.endSeq,
      roomId: seat.roomId,
      authorId: seat.authorId,
    };
    prepared = {
      input,
      birth: deps.requiredLaunches.prepareReplacement(
        input,
        seat.agentPath,
        recovery.currentAllowed
      ),
    };
  }
  // The summary's wait comes before the old chat's settings are read, so a level picked meanwhile
  // goes along.
  const summary = recovery ? undefined : await hooks.seedFor();
  let settings = old === null ? null : await deps.settingsOf(old);
  // A stored mode is the person-set level and wins; with none, the seat ran
  // at its agent's effective level, so that is what it keeps.
  let ranAt: string | undefined;
  if (!settings?.permissionMode) {
    ranAt = await deps.effectiveModeOf(seat, plan.runtime);
    if (old !== null) settings = await deps.settingsOf(old);
  }
  if (recovery && !recovery.currentAllowed()) throw new Error('Recovery admission changed.');
  const replacementSettings = deps.reseatSettings(
    settings,
    deps.declaredModes(plan.runtime),
    ranAt
  );
  let seedContext: string | undefined;
  if (recovery) {
    if (old === null || !deps.requiredLaunches || !prepared || !recovery.currentAllowed())
      throw new Error('Recovery admission changed.');
    deps.requiredLaunches.publish(prepared.input, recovery.currentAllowed, {
      birth: prepared.birth,
      settings: {
        ...replacementSettings,
        ...(settings?.fastMode !== undefined ? { fastMode: settings.fastMode } : {}),
      },
    });
    // Carry process-local marks before exposing the pending launch or yielding.
    carrySessionMarks(old, newSessionId);
    seedContext =
      'Your earlier room chat stopped on a server error. This is new work, not a retry.';
  } else {
    // Power and marks come before publication, with nothing slow between the settings' read and the
    // move; the marks once the summary they are for is written, with nothing awaited in between.
    await deps.saveSettings(newSessionId, replacementSettings, old);
    seedContext = summary;
    // Asked last, with nothing awaited before the move.
    if (seat.agentMoved?.()) throw new Error('The agent of this seat moved to another computer.');
    const summarised = plan.trigger === 'person' && seedContext !== undefined;
    if (old !== null) (summarised ? carrySummaryMarks : carrySessionMarks)(old, newSessionId);
    const within = old !== null && summarised ? recordsOf(seat, old, newSessionId) : undefined;
    if (!deps.rebind(seat.roomId, seat.authorId, newSessionId, within))
      throw new Error('The room would not move this seat to its new session.');
  }
  if (old !== null) hooks.recordSeatMove(old);
  hooks.pending({
    sessionId: newSessionId,
    ...(plan.target ? { accountHint: plan.target.id } : {}),
    ...(seedContext ? { seedContext } : {}),
  });
  deps.recordActivity({
    trigger: plan.trigger,
    ...(plan.by !== undefined ? { by: plan.by } : {}),
    roomId: seat.roomId,
    authorId: seat.authorId,
    entryId: plan.entryId,
    fromSessionId: old,
    toSessionId: newSessionId,
    fromAccountId: plan.current?.id ?? null,
    toAccountId: plan.target?.id ?? null,
    fromAccountLabel: plan.current ? (plan.current.label ?? plan.current.id) : null,
    toAccountLabel: plan.target ? (plan.target.label ?? plan.target.id) : null,
  });
  logger.info('[rooms] moved a seat to a fresh session', {
    roomId: seat.roomId,
    authorId: seat.authorId,
    trigger: plan.trigger,
    fromSessionId: old,
    toSessionId: newSessionId,
    toAccountId: plan.target?.id ?? null,
  });
  return { newSessionId, reason: reasonOf(plan) };
}

/** The write that saves the old chat's records on the new one, or refuses the move. */
function recordsOf(seat: Seat, old: string, newSessionId: string): SeatMoveWrite {
  return (tx) => {
    try {
      writeMovedSeatRecord(tx, old, newSessionId);
    } catch (err) {
      logger.warn('[rooms] could not carry a chat’s records; the seat stays', {
        roomId: seat.roomId,
        authorId: seat.authorId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new RoomError(
        'AGENT_RECORDS_UNREADABLE',
        'DorkOS couldn’t read this agent’s chat records, so it wasn’t moved. Try again.'
      );
    }
  };
}

/** The room line's reason for a move. */
function reasonOf(plan: {
  trigger: ReseatTrigger;
  by?: string;
  current?: SeatAccount;
  target?: NamedAccount;
}): ReseatNoticeReason {
  const to = plan.target ? (plan.target.label ?? plan.target.id) : '';
  switch (plan.trigger) {
    case 'failed':
      return { kind: 'failed' };
    case 'stranded':
      return { kind: 'stranded' };
    case 'person':
      return { kind: 'by-hand', by: plan.by ?? 'Somebody', to };
  }
}
