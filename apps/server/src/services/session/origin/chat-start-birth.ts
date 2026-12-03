import {
  eq,
  sessionBirthAllocations,
  sessionMetadata,
  sessionNativeBindings,
  type DbTransaction,
  type SessionBirthAllocation,
} from '@dorkos/db';
import { primaryOf, queueKeyOf } from '../resolution/session-key-registry.js';

/** The exact new spin-off. A chatless start has no durable starter or parent. */
export interface ChatStartBirth {
  kind: 'chat-start';
  sessionId: string;
  allocationCreatedAt: string;
  /** Absent if a durable starter already reserved this destination. */
  mintAtFirstSettings?: (tx: DbTransaction) => void;
  permissionMode: string | null;
  /** Local starter store's generation check on the same transaction. */
  sourceIsCurrent(tx: DbTransaction, id: string, allocation?: SessionBirthAllocation): boolean;
}

/** Reserve only a new destination, before any claim or first settings insert. */
export function allocateChatStart(tx: DbTransaction, birth: ChatStartBirth): void {
  const id = birth.sessionId;
  if (
    primaryOf(id) !== id ||
    queueKeyOf(id) !== id ||
    tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get() ||
    tx.select().from(sessionNativeBindings).where(eq(sessionNativeBindings.sessionId, id)).get()
  )
    throw new Error('The new chat already has a session.');
  tx.insert(sessionBirthAllocations)
    .values({
      sessionId: id,
      version: 1,
      sourceKind: 'internal',
      createdAt: birth.allocationCreatedAt,
      internalSource: { kind: 'server-mint', owner: 'chat-start', mintedSessionId: id },
    })
    .run();
}

/** Check the same owner on consumption and on cancellation of a losing claim. */
export function ownsChatStart(birth: ChatStartBirth, allocation: SessionBirthAllocation): boolean {
  return (
    allocation.sessionId === birth.sessionId &&
    allocation.version === 1 &&
    allocation.sourceKind === 'internal' &&
    allocation.createdAt === birth.allocationCreatedAt &&
    allocation.internalSource?.kind === 'server-mint' &&
    allocation.internalSource.owner === 'chat-start' &&
    allocation.internalSource.mintedSessionId === birth.sessionId
  );
}
