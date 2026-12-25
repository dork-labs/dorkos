/**
 * When a runtime may act for a chat that names no agent (C11 K5; Security
 * S-A and S-B on C13-3, the C13-5b ruling): only in the two account notices
 * an agentless chat's runtime raises, or a chat it carried to another account
 * (C6), and only when the chat has no agent.
 *
 * - The chat's own session record positively names no agent: written, from
 *   any source the other checks accept.
 * - The record cannot say (no stored folder after a restart, a refused folder,
 *   a failed read): written only from this Mac's own in-process sink, so the
 *   person still hears that their account ran out. Another computer's is
 *   refused.
 * - The record names an agent: refused; the agent's own rule applies.
 *
 * A run that recorded no agent is never the fact: its lookup may have failed.
 *
 * @module services/runs/records/agentless
 */
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { ChatAgentState } from './ports.js';

/**
 * What a chat's own session record says about its agent; `undefined` when no
 * port can read it, which always refuses.
 */
export type ChatAgentAnswer = ChatAgentState | undefined;

/**
 * Whether a record is one of the two account notices an agentless chat's runtime raises.
 *
 * @param record - A parsed record.
 */
function isAccountNotice(record: ComputerRecord): boolean {
  // A chat carried to another account is the same account's story (C6).
  if (record.kind === 'chat_carried_over') return true;
  return (
    record.kind === 'notice' &&
    (record.notice.notificationKind === 'account.limited' ||
      record.notice.notificationKind === 'account.reset')
  );
}

/**
 * Why a runtime may not act for this chat in this record, or `undefined` when it may.
 *
 * @param record - A parsed record whose actor is a runtime.
 * @param chatAgent - What the chat's own session record says about its agent.
 * @param local - Whether the record came from this Mac's own sink, compared by identity.
 */
export function agentlessRefusal(
  record: ComputerRecord,
  chatAgent: ChatAgentAnswer,
  local: boolean
): string | undefined {
  if (!isAccountNotice(record)) return 'a runtime acting for a chat';
  if (chatAgent === 'none') return undefined;
  if (chatAgent === 'unknown' && local) return undefined;
  return 'no agent is known for the chat';
}
