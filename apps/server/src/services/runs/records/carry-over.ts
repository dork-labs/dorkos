/**
 * A chat carried over to another account (Security's C6 ruling, C23b part
 * 2b): who asked, decided by the space, never by the record.
 *
 * A person's move starts at a door that knows its caller. The door binds a
 * request id to that move ({@link bindCarryOverRequest}): the chat, the chat's
 * agent, the target account, and one carry-over. The record names only the id.
 * The writer names the person ("You") only when the record matches what the id
 * was bound to, and uses the id up. A missing, unknown, used or mismatched id
 * is the chat's agent's move, or DorkOS's own for a chat with no agent: never a
 * person's, and never "You". The advisor's move is named by the space's own
 * registered advisor, DorkOS's by DorkOS.
 *
 * @module services/runs/records/carry-over
 */
import { randomUUID } from 'node:crypto';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { sessionPath } from '@dorkos/shared/session-link';
import { logger } from '../../../lib/logger.js';
import { portOf, type RecordContext, type RecordPorts } from './ports.js';

/** What a person's request to move a chat was bound to, when they asked. */
interface CarryOverBinding {
  chatId: string;
  /** The chat's agent then, or `null` for a chat with no agent. */
  agentId: string | null;
  /** The account they picked, or `null` when the service picks it. */
  targetAccountId: string | null;
  /** When it was bound (ms), so an unused binding is forgotten. */
  at: number;
}

/** How long a binding waits for its move's record. */
const BINDING_TTL_MS = 10 * 60 * 1_000;
/** Most bindings held at once; the oldest is forgotten past it. */
const BINDINGS_MAX = 1_000;
const bindings = new Map<string, CarryOverBinding>();

/**
 * Bind a request id to a person's move of one chat, at the door that knows the
 * person asked. Never from a request body: the caller is the door's own. The
 * chat's agent comes from the same source as the record's actor: the chat's
 * home, as the agent facts port answers (`chatNoticeAgentId`). Two sources
 * could disagree, and a person's move would then be credited to the agent.
 *
 * @param move - The chat, its agent (`null` for none) and the account picked (`null` when the service picks).
 * @param now - The clock (ms).
 * @returns The id to hand to the move.
 */
export function bindCarryOverRequest(
  move: Pick<CarryOverBinding, 'chatId' | 'agentId' | 'targetAccountId'>,
  now: number = Date.now()
): string {
  const id = randomUUID();
  bindings.set(id, { ...move, at: now });
  if (bindings.size > BINDINGS_MAX) bindings.delete(bindings.keys().next().value!);
  return id;
}

/**
 * Forget every binding.
 *
 * @internal Exported for testing.
 */
export function forgetCarryOverRequests(): void {
  bindings.clear();
}

/** The record's agent, or `null` when a runtime acts for a chat with no agent. */
function agentOfRecord(record: ComputerRecordOf<'chat_carried_over'>): string | null {
  return record.actor.kind === 'agent' ? record.actor.agentId : null;
}

/** Whether the record is the move its request id was bound to; uses the id up when it is. */
function boundToPerson(record: ComputerRecordOf<'chat_carried_over'>, now: number): boolean {
  if (record.by !== 'request' || record.requestId === undefined) return false;
  const binding = bindings.get(record.requestId);
  if (!binding || now - binding.at > BINDING_TTL_MS) return false;
  const matches =
    binding.chatId === record.chatId &&
    binding.agentId === agentOfRecord(record) &&
    (binding.targetAccountId === null || binding.targetAccountId === record.toAccountId);
  if (!matches) {
    logger.warn('[runs] a carry-over named a request it was not bound to', {
      chatId: record.chatId,
    });
    return false;
  }
  bindings.delete(record.requestId);
  return true;
}

/** Who the line names: a person, the space's advisor, the chat's agent, or DorkOS. */
function moverOf(
  record: ComputerRecordOf<'chat_carried_over'>,
  ports: RecordPorts,
  now: number
): { actorType: 'user' | 'agent' | 'system'; actorId?: string; actorLabel: string; by: string } {
  if (boundToPerson(record, now)) return { actorType: 'user', actorLabel: 'You', by: 'person' };
  if (record.by === 'advisor') {
    const advisor = ports.advisor?.();
    return {
      actorType: 'system',
      actorLabel:
        advisor !== undefined && advisor === record.advisorId ? advisor : 'Account advisor',
      by: 'advisor',
    };
  }
  const agentId = agentOfRecord(record);
  if (record.by === 'request' && agentId !== null) {
    const agent = ports.agentOf?.(agentId);
    return {
      actorType: 'agent',
      actorId: agentId,
      actorLabel: agent?.name ?? 'An agent',
      by: 'agent',
    };
  }
  return { actorType: 'system', actorLabel: 'DorkOS', by: 'dorkos' };
}

/** An id, never words: what another computer may put where the home's line shows an id. */
const PLAIN_ID = /^[A-Za-z0-9._:-]{1,200}$/u;

/**
 * A chat carried over, as its Activity line: who moved it (above), from which
 * account to which, by the space's own account names, and both chat ids.
 * An account the space has no name for shows its id, so another computer's
 * must read as an id: one that does not is an account that is not registered,
 * and a new chat or a runtime that does not is refused.
 *
 * @param record - The checked record; its actor is the source chat's agent or runtime.
 * @param ports - The registered ports.
 * @param ctx - Where it came from; the sink's checks already held.
 * @param now - The clock (ms).
 * @returns Whether it was written.
 */
export function writeChatCarriedOver(
  record: ComputerRecordOf<'chat_carried_over'>,
  ports: RecordPorts,
  ctx: RecordContext = {},
  now: number = Date.now()
): boolean {
  const activity = portOf(ports, 'activity', record.kind);
  const label = portOf(ports, 'accountLabel', record.kind);
  const remote = ctx.reportedBy !== undefined;
  if (remote && ![record.toChatId, record.toRuntime ?? 'none'].every((id) => PLAIN_ID.test(id))) {
    return false;
  }
  const accountId = (id: string | null) =>
    id !== null && remote && !PLAIN_ID.test(id) ? null : id;
  const fromAccountId = accountId(record.fromAccountId);
  const toAccountId = accountId(record.toAccountId);
  const { by, ...mover } = moverOf(record, ports, now);
  const from = label(fromAccountId);
  const to = label(toAccountId, record.toRuntime);
  void activity
    .emit({
      ...mover,
      category: 'agent',
      eventType: 'session.continued',
      resourceType: 'session',
      resourceId: record.toChatId,
      summary: `Moved a chat from ${from} to ${to} because ${from} ran out of usage`,
      linkPath: sessionPath({ session: record.toChatId }),
      metadata: {
        by,
        advisorId: by === 'advisor' ? (record.advisorId ?? null) : null,
        sourceSessionId: record.chatId,
        newSessionId: record.toChatId,
        fromAccountId,
        toAccountId,
        toRuntime: record.toRuntime ?? 'claude-code',
      },
    })
    .catch(() => undefined);
  return true;
}
