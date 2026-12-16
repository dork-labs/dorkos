import type { RecoveryLaunchInput } from '../../rooms/reseat/required-launch-store.js';
/** Physical pre-publication recovery source, separate from permission to launch. */
import {
  and,
  authors,
  eq,
  roomSessions,
  sessionMetadata,
  sessionNativeBindings,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { currentDispatchId } from '../../../lib/dispatch-context.js';
import { SessionEventStore } from '../../session/session-event-store.js';
import {
  latestClaudeRoomServerFailure,
  type PriorRoomServerFailure,
} from '../../session/history/latest-room-failure.js';

/** Prepared by the actual replacement mint while its old seat and handoff still exist. */
export interface RecoveryBirthContext {
  kind: 'required-recovery';
  allocationCreatedAt: string;
  requirementId: string;
  destinationSessionId: string;
  sourceSessionId: string;
  sourceDispatchId: string;
  startSeq: number;
  endSeq: number;
  roomId: string;
  authorId: string;
  agentPath: string;
  seatCreatedAt: string;
  handoffDispatchId: string;
  root: string;
}

/**
 * The source chat's last turn, read inside the caller's transaction, when it is a room turn
 * that failed on a server error in that room. The room seat's publication reads it here, so the
 * rooms domain reads no chat events itself (DOR-5628).
 *
 * @param tx - The transaction that also moves the seat.
 * @param sessionId - The failed seat's chat.
 * @param roomId - The room the failed turn must belong to.
 */
export function latestRecoverySourceFailure(
  tx: DbTransaction,
  sessionId: string,
  roomId: string
): PriorRoomServerFailure | null {
  return latestClaudeRoomServerFailure(
    new SessionEventStore(tx as unknown as Db).readLatestTurnStrict(sessionId),
    roomId
  );
}

/** Re-read the actual old generation and failed dispatch inside the owning transaction. */
export function currentRecoveryBirthSource(
  tx: DbTransaction,
  context: RecoveryBirthContext
): boolean {
  if (context.destinationSessionId === context.sourceSessionId) return false;
  if (!context.handoffDispatchId || currentDispatchId() !== context.handoffDispatchId) return false;
  const seat = tx
    .select()
    .from(roomSessions)
    .where(
      and(eq(roomSessions.roomId, context.roomId), eq(roomSessions.authorId, context.authorId))
    )
    .get();
  const author = tx.select().from(authors).where(eq(authors.id, context.authorId)).get();
  const source = tx
    .select()
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, context.sourceSessionId))
    .get();
  const native = tx
    .select()
    .from(sessionNativeBindings)
    .where(eq(sessionNativeBindings.sessionId, context.sourceSessionId))
    .get();
  const failure = latestRecoverySourceFailure(tx, context.sourceSessionId, context.roomId);
  return (
    seat?.sessionId === context.sourceSessionId &&
    seat.createdAt === context.seatCreatedAt &&
    author?.kind === 'agent' &&
    author.retiredAt === null &&
    author.naturalKey === context.agentPath &&
    source?.runtime === 'claude-code' &&
    source.agentPath === context.agentPath &&
    (!native || (native.runtime === 'claude-code' && native.account === context.root)) &&
    failure?.dispatchId === context.sourceDispatchId &&
    failure.startSeq === context.startSeq &&
    failure.endSeq === context.endSeq
  );
}

/** Keep a person's cap with the mode carried from the verified seat, even after an awaited read. */
export function recoveryModeMark(
  tx: DbTransaction,
  birth: RecoveryBirthContext,
  carriedMode: string | null | undefined
): { permissionModeByPerson?: true } {
  const source = tx
    .select({
      mode: sessionMetadata.permissionMode,
      byPerson: sessionMetadata.permissionModeByPerson,
    })
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, birth.sourceSessionId))
    .get();
  if (!source?.byPerson || source.mode === null) return {};
  if (source.mode !== carriedMode) throw new Error('Recovery birth source changed.');
  return { permissionModeByPerson: true };
}

/** The prepared mint and published immutable requirement must describe the same replacement. */
export function recoveryBirthMatchesInput(
  birth: RecoveryBirthContext,
  input: RecoveryLaunchInput
): boolean {
  return (
    birth.requirementId === input.id &&
    birth.destinationSessionId === input.destinationSessionId &&
    birth.sourceSessionId === input.sourceSessionId &&
    birth.sourceDispatchId === input.sourceDispatchId &&
    birth.startSeq === input.startSeq &&
    birth.endSeq === input.endSeq &&
    birth.roomId === input.roomId &&
    birth.authorId === input.authorId &&
    birth.root === input.root
  );
}
