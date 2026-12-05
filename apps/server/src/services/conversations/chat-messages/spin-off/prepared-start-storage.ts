/** Identity and use of the exact pending chat, checked inside its SQLite transaction. */
import { createHash } from 'node:crypto';
import {
  and,
  eq,
  preparedChatStarts as table,
  or,
  sessionBirthAllocations,
  sessionNativeBindings,
  sessionMetadata,
  type PreparedChatStart,
  chatLinks,
  sessionContext,
  sessionDraftSources,
  sessionLimits,
  sessionMessageQueue,
  sessionOutsideWords,
  sessionStartedBy,
  sessionTouches,
  workClaims,
  type DbTransaction,
} from '@dorkos/db';
import type { holdsCappedLaunch, reserveCappedLaunch } from '../../../session/launch/launch-cap.js';
import type { ChatStartBirth } from '../../../session/origin/chat-start-birth.js';

import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import type { RunStore, TurnRun } from '../../../runs/index.js';

/** Bind stored lease evidence to its exact original bytes. */
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');

/** Bind a REST lease to its original caller without recording that binding in the plan. */
export function leaseDigest(secret: string, binding: string | undefined): string {
  return digest(binding === undefined ? secret : JSON.stringify([binding, secret]));
}

/** Synchronous computer-owned identity and capacity decisions for this local launch. */
export interface PreparedComputer {
  original(sessionId: string): boolean;
  birth(sessionId: string): ChatStartBirth;
  reserve: typeof reserveCappedLaunch;
  holds: typeof holdsCappedLaunch;
}

/** Check for independent chat ownership at birth, release and rollback. */
export interface PreparedChatChecks {
  computer: PreparedComputer;
  hasLiveSession(id: string): boolean;
  hasRunForKey: RunStore['hasRunForKey'];
}

/** Allow claim or rollback only while the unchanged first row still belongs to this lease. */
export function untouched(
  tx: DbTransaction,
  row: PreparedChatStart,
  options: PreparedChatChecks
): boolean {
  const id = row.sessionId;
  if (!row.settingsHash || !options.computer.original(id) || options.hasLiveSession(id))
    return false;
  const settings = tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();
  return (
    settings?.runtime === null &&
    digest(JSON.stringify(settings)) === row.settingsHash &&
    !tx.select().from(sessionNativeBindings).where(eq(sessionNativeBindings.sessionId, id)).get() &&
    !tx
      .select()
      .from(sessionBirthAllocations)
      .where(eq(sessionBirthAllocations.sessionId, id))
      .get() &&
    !options.hasRunForKey(tx, id) &&
    !tx.select().from(sessionMessageQueue).where(eq(sessionMessageQueue.sessionId, id)).get() &&
    !tx.select().from(sessionContext).where(eq(sessionContext.sessionId, id)).get() &&
    !tx.select().from(sessionDraftSources).where(eq(sessionDraftSources.sessionId, id)).get() &&
    !tx.select().from(sessionStartedBy).where(eq(sessionStartedBy.sessionId, id)).get() &&
    !tx.select().from(sessionTouches).where(eq(sessionTouches.sessionId, id)).get() &&
    !tx
      .select()
      .from(chatLinks)
      .where(or(eq(chatLinks.fromSessionId, id), eq(chatLinks.toSessionId, id)))
      .get() &&
    !tx.select().from(sessionLimits).where(eq(sessionLimits.sessionId, id)).get() &&
    !tx.select().from(sessionOutsideWords).where(eq(sessionOutsideWords.sessionId, id)).get() &&
    !tx.select().from(workClaims).where(eq(workClaims.sessionId, id)).get()
  );
}

/** The private status projection. No launch plan or secret is present. */
export type PreparedStartReceipt =
  | { state: 'missing' }
  | {
      state: PreparedChatStart['state'];
      sessionId: string;
      leaseId: string;
      admissionExpiresAt: number;
      acceptedMessageId?: string;
    };

/** Match only this exact private lease. */
export function match(row: PreparedChatStart) {
  return and(
    eq(table.sessionId, row.sessionId),
    eq(table.leaseId, row.leaseId),
    eq(table.ownerAgentId, row.ownerAgentId),
    eq(table.ownerAgentPath, row.ownerAgentPath),
    eq(table.secretHash, row.secretHash)
  );
}

/** Project status without disclosing the stored plan. */
export function view(row: PreparedChatStart | undefined): PreparedStartReceipt {
  if (!row) return { state: 'missing' };
  return {
    sessionId: row.sessionId,
    leaseId: row.leaseId,
    admissionExpiresAt: row.admissionExpiresAt,
    state: row.state,
    ...(row.state === 'released' && row.attemptId ? { acceptedMessageId: row.attemptId } : {}),
  };
}

/** Only a first event from this original turn proves delivery across a restart. */
export function deliveredAttempt(
  row: PreparedChatStart,
  options: {
    boot: string;
    computer: PreparedComputer;
    readRun?: (id: string) => TurnRun | undefined;
  }
): string | undefined {
  if (row.state !== 'uncertain' || row.boot === options.boot || !row.attemptId || !options.readRun)
    return;
  let run: TurnRun | undefined;
  try {
    if (!options.computer.original(row.sessionId)) return;
    run = options.readRun(row.attemptId);
  } catch {
    // An unavailable original owner cannot resolve the uncertainty.
    return;
  }
  const caller = dorkReferenceOrNull('agent', row.ownerAgentId);
  const accepted =
    !!run &&
    run.id === row.attemptId &&
    run.sessionId === row.sessionId &&
    run.ownerEpoch === row.boot &&
    run.agentId === row.ownerAgentId &&
    !!caller &&
    run.askedByRef === caller &&
    run.openedBy === 'caller' &&
    run.origin?.kind === 'agent-launch' &&
    run.chainId === run.id &&
    run.attempt === 1 &&
    run.attemptReason === 'initial' &&
    run.continuesRunId === null &&
    (run.runtime === 'codex' || run.runtime === 'opencode') &&
    (run.status === 'running' || run.status === 'ended' || run.status === 'settled') &&
    run.runtimeTurnRef !== null &&
    !!run.startedAt &&
    !!run.deliveredAt;
  return accepted ? row.attemptId : undefined;
}
