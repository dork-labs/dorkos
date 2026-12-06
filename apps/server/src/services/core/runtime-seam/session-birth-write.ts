import { isDeepStrictEqual } from 'node:util';
import { currentRecoveryBirthSource, type RecoveryBirthContext } from './recovery-birth-source.js';
/** Synchronous birth transfer. Existing owner routes supply context after their normal admission checks. */
import {
  agents,
  and,
  authors,
  chatLinks,
  chatMessages,
  eq,
  roomSessions,
  sessionBirthAllocations,
  sessionDraftSources,
  sessionLocations,
  sessionMessageQueue,
  sessionMetadata,
  sessionNativeBindings,
  type Db,
  type DbTransaction,
  type SessionBirthAllocation,
} from '@dorkos/db';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import type { RoomSeatSource } from '@dorkos/shared/turn-chat-box';
import type { ChatStartBirth } from '../../session/origin/chat-start-birth.js';
import { primaryOf, queueKeyOf } from '../../session/resolution/session-key-registry.js';

/** The seat's exact receipt. Only the launch path adds `directTodo`, never the wire. */
export type RoomSeatBirthWriteContext = RoomSeatSource & { readonly directTodo?: true };

/** The exact saved move, with the room's durable run witness for an automatic room move. */
export interface ContinuationBirthWriteContext {
  kind: 'continuation-link';
  sessionId: string;
  allocationCreatedAt: string;
  movedRoomRunIsCurrent?: (tx: DbTransaction) => boolean;
}

/** The exact scheduled run that reserved its own new chat. */
export interface TaskRunBirthWriteContext {
  kind: 'task-run';
  runId: string;
  scheduleId: string;
  sessionId: string;
  runtime: string;
  allocationCreatedAt: string;
  /** The task store rechecks the run on this exact transaction. */
  sourceIsCurrent: (tx: DbTransaction, context: TaskRunBirthWriteContext) => boolean;
}

/** The exact retained placement that requested a new computer chat. */
interface ComputerMintBirthContext {
  kind: 'computer-mint';
  sessionId: string;
  agentId: string;
  anchor: string;
  /** Re-read the same registered runtime and retained local placement at binding. */
  placementIsCurrent(): boolean;
}

/** Prepared server inputs. These values describe an admitted owner and never grant admission themselves. */
export type SessionBirthWriteContext = {
  allocationCreatedAt: string;
} & (
  | RecoveryBirthContext
  | ChatStartBirth
  | ComputerMintBirthContext
  | TaskRunBirthWriteContext
  | {
      kind: 'todo-turn';
      sessionId: string;
      agentPath: string;
      runtime: string;
      sourceIsCurrent(tx: DbTransaction): boolean;
    }
  | {
      kind: 'person-location';
      sessionId: string;
      ownerId: string;
      locationId: string;
      cwd: string;
      sourceCreatedAt?: string;
    }
  | {
      kind: 'person-agent';
      sessionId: string;
      ownerId: string;
      registeredAgentId: string;
      recordedRegisteredPath: string;
      sourceCreatedAt: string;
    }
  | {
      kind: 'chat-message';
      delivery: 'live-fresh' | 'dispatcher-restart';
      receiptId: string;
      queueMessageId: string;
      fromSessionId: string;
      fromAgentPath: string;
      targetAgent?: { id: string; path: string };
    }
  | RoomSeatBirthWriteContext
  | ContinuationBirthWriteContext
);

/** Refuse a fresh birth at an alias or an ID already attached to a runtime session. */
export function assertFreshSessionBirthKey(tx: DbTransaction, sessionId: string): void {
  if (
    primaryOf(sessionId) !== sessionId ||
    queueKeyOf(sessionId) !== sessionId ||
    tx
      .select({ id: sessionNativeBindings.sessionId })
      .from(sessionNativeBindings)
      .where(eq(sessionNativeBindings.sessionId, sessionId))
      .get()
  )
    throw new SessionBirthWriteError('metadata');
}

/** Copy prepared facts before an await, retaining trusted synchronous owner readers. */
export function snapshotSessionBirth(context: SessionBirthWriteContext | undefined) {
  if (context && ('sourceIsCurrent' in context || context.kind === 'continuation-link'))
    return { ...context };
  return context?.kind === 'computer-mint' ? { ...context } : structuredClone(context);
}

type InsertBirthFields = { readonly modelLaunchState?: 'pending-v1' };
type BirthWritePurpose = 'room-seat-settings' | 'computer-mint-binding' | 'chat-start-settings';
type SyncWrite<T> = (
  tx: DbTransaction,
  insertBirth: InsertBirthFields
) => T extends PromiseLike<unknown> ? never : T;

/** A source disagreement prevents this write from certifying birth. */
export class SessionBirthWriteError extends Error {
  readonly code = 'SESSION_BIRTH_CONTEXT_UNAVAILABLE';
  constructor(readonly reason: 'context' | 'source' | 'metadata' | 'write' | 'async') {
    super(`Session birth write refused: ${reason}`);
    this.name = 'SessionBirthWriteError';
  }
}

function assertContinuationLink(
  tx: DbTransaction,
  sessionId: string,
  context: ContinuationBirthWriteContext
): void {
  if (
    context.sessionId !== sessionId ||
    primaryOf(sessionId) !== sessionId ||
    queueKeyOf(sessionId) !== sessionId
  )
    throw new SessionBirthWriteError('source');
  const link = tx.select().from(chatLinks).where(eq(chatLinks.toSessionId, sessionId)).get();
  if (
    !link ||
    link.createdAt !== context.allocationCreatedAt ||
    (link.why !== 'person' && link.why !== 'account_out') ||
    (context.movedRoomRunIsCurrent &&
      (link.why !== 'account_out' || context.movedRoomRunIsCurrent(tx) !== true))
  )
    throw new SessionBirthWriteError('source');
}

/** Re-read location, registration, receipt or seat generation through the caller's existing transaction. */
function assertSource(
  tx: DbTransaction,
  sessionId: string,
  allocation: SessionBirthAllocation,
  context: SessionBirthWriteContext | undefined
): typeof sessionDraftSources.$inferInsert | undefined {
  if (!context || allocation.createdAt !== context.allocationCreatedAt)
    throw new SessionBirthWriteError('context');
  if (context.kind === 'required-recovery') {
    if (
      context.destinationSessionId !== sessionId ||
      allocation.sourceKind !== 'internal' ||
      allocation.internalSource?.kind !== 'required-recovery' ||
      allocation.internalSource.requirementId !== context.requirementId ||
      allocation.internalSource.mintedSessionId !== sessionId ||
      !currentRecoveryBirthSource(tx, context)
    )
      throw new SessionBirthWriteError('source');
    return;
  }
  if (context.kind === 'person-location') {
    if (context.sessionId !== sessionId || primaryOf(sessionId) !== sessionId)
      throw new SessionBirthWriteError('context');
    const location = tx
      .select()
      .from(sessionLocations)
      .where(
        and(
          eq(sessionLocations.id, context.locationId),
          eq(sessionLocations.ownerId, context.ownerId)
        )
      )
      .get();
    if (
      allocation.sourceKind !== 'person-location' ||
      allocation.ownerId !== context.ownerId ||
      allocation.locationId !== context.locationId ||
      !location ||
      location.cwd !== context.cwd ||
      (context.sourceCreatedAt !== undefined && location.createdAt !== context.sourceCreatedAt)
    )
      throw new SessionBirthWriteError('source');
    return {
      sessionId,
      ownerId: location.ownerId,
      sourceKind: 'person-location',
      locationId: location.id,
      sourcePath: location.cwd,
      sourceCreatedAt: location.createdAt,
    };
  }
  if (context.kind === 'person-agent') {
    if (context.sessionId !== sessionId || primaryOf(sessionId) !== sessionId)
      throw new SessionBirthWriteError('context');
    const agent = tx.select().from(agents).where(eq(agents.id, context.registeredAgentId)).get();
    if (
      allocation.sourceKind !== 'person-agent' ||
      allocation.ownerId !== context.ownerId ||
      allocation.registeredAgentId !== context.registeredAgentId ||
      allocation.recordedRegisteredPath !== context.recordedRegisteredPath ||
      !agent ||
      agent.projectPath !== context.recordedRegisteredPath ||
      agent.registeredAt !== context.sourceCreatedAt ||
      tx.select().from(roomSessions).where(eq(roomSessions.sessionId, sessionId)).get()
    )
      throw new SessionBirthWriteError('source');
    return {
      sessionId,
      ownerId: context.ownerId,
      sourceKind: 'person-agent',
      registeredAgentId: agent.id,
      sourcePath: agent.projectPath,
      sourceCreatedAt: agent.registeredAt,
    };
  }
  if (allocation.sourceKind !== 'internal') throw new SessionBirthWriteError('source');
  const source = allocation.internalSource;
  if (context.kind === 'todo-turn' || context.kind === 'chat-start') {
    assertFreshSessionBirthKey(tx, sessionId);
    if (
      context.sessionId !== sessionId ||
      (context.kind === 'todo-turn' &&
        (source?.kind !== 'server-mint' ||
          source.owner !== 'todo-turn' ||
          source.mintedSessionId !== sessionId)) ||
      context.sourceIsCurrent(tx, sessionId, allocation) !== true
    )
      throw new SessionBirthWriteError('source');
    return;
  }
  if (context.kind === 'computer-mint') {
    const agent = tx.select().from(agents).where(eq(agents.id, context.agentId)).get();
    if (
      source?.kind !== 'server-mint' ||
      source.owner !== 'computer-local' ||
      source.mintedSessionId !== sessionId ||
      context.sessionId !== sessionId ||
      primaryOf(sessionId) !== sessionId ||
      agent?.projectPath !== context.anchor ||
      agent.runtime !== 'opencode' ||
      !context.placementIsCurrent()
    )
      throw new SessionBirthWriteError('source');
    return;
  }
  if (context.kind === 'task-run') {
    if (
      source?.kind !== 'task-run' ||
      source.runId !== context.runId ||
      source.mintedSessionId !== sessionId ||
      context.sessionId !== sessionId ||
      primaryOf(sessionId) !== sessionId ||
      context.sourceIsCurrent(tx, context) !== true
    )
      throw new SessionBirthWriteError('source');
    return;
  }
  if (context.kind === 'continuation-link') {
    if (
      source?.kind !== 'server-mint' ||
      source.owner !== 'carry-over' ||
      source.mintedSessionId !== sessionId
    )
      throw new SessionBirthWriteError('source');
    assertContinuationLink(tx, sessionId, context);
    return;
  }
  if (context.kind === 'chat-message') {
    const receipt = tx
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, context.receiptId))
      .get();
    if (
      source?.kind !== 'chat-message' ||
      source.receiptId !== context.receiptId ||
      source.queueMessageId !== context.queueMessageId ||
      source.fromSessionId !== context.fromSessionId ||
      source.mintedToSessionId !== sessionId ||
      !receipt ||
      receipt.toSessionId !== sessionId ||
      receipt.fromSessionId !== context.fromSessionId ||
      receipt.fromAgentPath !== context.fromAgentPath ||
      receipt.queueMessageId !== context.queueMessageId ||
      receipt.deliveryRoute !== 'chat'
    )
      throw new SessionBirthWriteError('source');
    if (source.targetAgentId !== context.targetAgent?.id)
      throw new SessionBirthWriteError('source');
    if (context.targetAgent) {
      const target = tx.select().from(agents).where(eq(agents.id, context.targetAgent.id)).get();
      if (!target || target.projectPath !== context.targetAgent.path)
        throw new SessionBirthWriteError('source');
    }
    const queued = tx
      .select()
      .from(sessionMessageQueue)
      .where(eq(sessionMessageQueue.id, context.queueMessageId))
      .get();
    if (context.delivery === 'dispatcher-restart' && !queued)
      throw new SessionBirthWriteError('source');
    if (
      queued &&
      (queued.sessionId !== sessionId || queued.clientId !== chatClientId(context.fromSessionId))
    )
      throw new SessionBirthWriteError('source');
    return;
  }
  if (
    source?.kind !== 'room-seat' ||
    ((context.delivery || context.directTodo) && primaryOf(sessionId) !== sessionId) ||
    source.roomId !== context.roomId ||
    source.authorId !== context.authorId ||
    source.boundSessionId !== sessionId ||
    source.seatCreatedAt !== context.seatCreatedAt
  )
    throw new SessionBirthWriteError('source');
  const seat = tx
    .select()
    .from(roomSessions)
    .where(
      and(eq(roomSessions.roomId, context.roomId), eq(roomSessions.authorId, context.authorId))
    )
    .get();
  const author = tx.select().from(authors).where(eq(authors.id, context.authorId)).get();
  if (
    !seat ||
    seat.sessionId !== sessionId ||
    seat.createdAt !== context.seatCreatedAt ||
    !author ||
    author.kind !== 'agent' ||
    author.naturalKey !== context.agentPath ||
    author.retiredAt !== null
  )
    throw new SessionBirthWriteError('source');
}

/** Run the existing SQL and transfer a validated allocation inside an already owned transaction. */
export function withinSessionBirthWrite<T>(
  tx: DbTransaction,
  sessionId: string,
  context: SessionBirthWriteContext | undefined,
  write: SyncWrite<T>
): T {
  return tx.transaction((nested) => writeWithin(nested, sessionId, context, write));
}

function writeWithin<T>(
  tx: DbTransaction,
  sessionId: string,
  context: SessionBirthWriteContext | undefined,
  write: SyncWrite<T>,
  purpose?: BirthWritePurpose
): T {
  if (Object.prototype.toString.call(write) === '[object AsyncFunction]')
    throw new SessionBirthWriteError('async');
  const prepared = snapshotSessionBirth(context);
  const computerMint = prepared?.kind === 'computer-mint' ? prepared : undefined;
  if (Boolean(computerMint) !== (purpose === 'computer-mint-binding'))
    throw new SessionBirthWriteError('source');
  if (computerMint) {
    const occupied = tx
      .select({ sessionId: sessionNativeBindings.sessionId })
      .from(sessionNativeBindings)
      .where(eq(sessionNativeBindings.sessionId, sessionId))
      .get();
    if (occupied) throw new SessionBirthWriteError('metadata');
    tx.insert(sessionBirthAllocations)
      .values({
        sessionId,
        version: 1,
        createdAt: computerMint.allocationCreatedAt,
        sourceKind: 'internal',
        internalSource: {
          kind: 'server-mint',
          owner: 'computer-local',
          mintedSessionId: sessionId,
        },
      })
      .run();
  }
  const start = prepared?.kind === 'chat-start' ? prepared : undefined;
  if (Boolean(start) !== (purpose === 'chat-start-settings'))
    throw new SessionBirthWriteError('source');
  // A start without a recorded parent has no earlier start row. Its first
  // settings INSERT owns the mint and consumption in this one transaction.
  start?.mintAtFirstSettings?.(tx);
  const roomSeat = prepared?.kind === 'room-seat' ? prepared : undefined;
  const retainRoomSeat = purpose === 'room-seat-settings';
  if (retainRoomSeat && roomSeat?.delivery !== 'person-http')
    throw new SessionBirthWriteError('source');
  const readChat = () =>
    tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get();
  const key = eq(sessionBirthAllocations.sessionId, sessionId);
  const readAllocation = () => tx.select().from(sessionBirthAllocations).where(key).get();
  const allocation = readAllocation();
  if (!allocation) {
    if (prepared?.kind === 'continuation-link') {
      // Settings and binding can arrive together. Only the first stamps birth.
      assertContinuationLink(tx, sessionId, prepared);
      const row = readChat();
      if (!row?.modelLaunchState) throw new SessionBirthWriteError('context');
      return runSync(write, tx, {});
    }
    if (prepared) throw new SessionBirthWriteError('context');
    return runSync(write, tx, {});
  }
  const before = readChat();
  if (before && !(roomSeat && isPendingUnbound(before)))
    throw new SessionBirthWriteError('metadata');
  const source = assertSource(tx, sessionId, allocation, prepared);
  const result = runSync(write, tx, { modelLaunchState: 'pending-v1' });
  const after = readChat();
  if (!after || after.modelLaunchState !== 'pending-v1') throw new SessionBirthWriteError('write');
  const currentAllocation = readAllocation();
  if (JSON.stringify(currentAllocation) !== JSON.stringify(allocation))
    throw new SessionBirthWriteError('context');
  if (!isDeepStrictEqual(source, assertSource(tx, sessionId, allocation, prepared)))
    throw new SessionBirthWriteError('source');
  if (retainRoomSeat) {
    if (!isPendingUnbound(after)) throw new SessionBirthWriteError('write');
    return result;
  }
  if (roomSeat && (after.runtime === null || after.agentPath !== roomSeat.agentPath))
    throw new SessionBirthWriteError('write');
  if (
    computerMint &&
    (after.runtime !== 'computer-local' || after.agentPath !== computerMint.anchor)
  )
    throw new SessionBirthWriteError('write');
  if (
    start &&
    (!isPendingUnbound(after) ||
      (start.permissionMode !== null && after.permissionMode !== start.permissionMode))
  )
    throw new SessionBirthWriteError('write');
  if (
    prepared?.kind === 'todo-turn' &&
    (after.runtime !== prepared.runtime || after.agentPath !== prepared.agentPath)
  )
    throw new SessionBirthWriteError('write');
  if (prepared?.kind === 'task-run' && after.runtime !== prepared.runtime)
    throw new SessionBirthWriteError('write');
  if (source && after.runtime === null) {
    const recorded = tx.insert(sessionDraftSources).values(source).run();
    if (recorded.changes !== 1) throw new SessionBirthWriteError('write');
  }
  const consumed = tx.delete(sessionBirthAllocations).where(key).run();
  if (consumed.changes !== 1) throw new SessionBirthWriteError('write');
  return result;
}

function isPendingUnbound(row: typeof sessionMetadata.$inferSelect): boolean {
  return (
    row.runtime === null &&
    row.modelLaunchState === 'pending-v1' &&
    row.agentPath === null &&
    row.launchOrigin === null
  );
}

function runSync<T>(write: SyncWrite<T>, tx: DbTransaction, fields: InsertBirthFields): T {
  const result = write(tx, Object.freeze(fields));
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    'then' in result &&
    typeof result.then === 'function'
  )
    throw new SessionBirthWriteError('async');
  return result;
}

/** Run a standalone birth transaction. A person's settings keep the pending room source until binding. */
export function withSessionBirthWrite<T>(
  db: Db,
  sessionId: string,
  context: SessionBirthWriteContext | undefined,
  write: SyncWrite<T>,
  purpose?: BirthWritePurpose
): T {
  return db.transaction((tx) => writeWithin(tx, sessionId, context, write, purpose), {
    behavior: 'immediate',
  });
}

/** Bind with the same metadata transaction, reserving a new placement only for the computer mint. */
export function withBindingBirthWrite<T>(
  db: Db,
  sessionId: string,
  context: SessionBirthWriteContext | undefined,
  write: SyncWrite<T>
): T {
  const purpose = context?.kind === 'computer-mint' ? 'computer-mint-binding' : undefined;
  return withSessionBirthWrite(db, sessionId, context, write, purpose);
}
