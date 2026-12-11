/**
 * Each live turn's own connector principal, by the chat it runs in (DOR-5645).
 *
 * A runtime's turn registers how to resolve its principal (the same call its in-process or
 * listener MCP tools make) when its connected apps open, and leaves when the turn ends. The
 * agent-shell connector capabilities read it, so a command in the turn's shell acts with exactly
 * the principal the turn's own MCP tools would: same binding, same agent, same chat, revalidated
 * on every call. Nothing here mints a principal; a turn that never opened its connected apps, or
 * one that has ended, has none to give.
 *
 * Process-local and bounded: one entry per chat, replaced by the chat's next turn.
 *
 * @module services/runtimes/connectors/chat-principals
 */
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';

/** One live turn's principal, and the ids its chat answers to. */
export interface ChatPrincipalEntry {
  /** Whether the turn's chat answers to this id (its DorkOS id, or a runtime's own id for it). */
  readonly answersTo: (chatId: string) => boolean;
  /** Resolve the turn's own principal; throws once the turn is retired. */
  readonly resolve: () => Promise<ServerPrincipalProof | undefined>;
}

const live = new Map<string, ChatPrincipalEntry>();

/**
 * Register a turn's principal under its chat, replacing the chat's previous turn.
 *
 * @param chatId - The chat's DorkOS id.
 * @param entry - How to resolve the principal, and which ids the chat answers to.
 * @returns Removes this entry, and only this one, when the turn ends.
 */
export function registerChatPrincipal(chatId: string, entry: ChatPrincipalEntry): () => void {
  live.set(chatId, entry);
  return () => {
    if (live.get(chatId) === entry) live.delete(chatId);
  };
}

/**
 * The live turn's own principal for a chat, or `undefined` when no turn in it holds one.
 *
 * By the chat's DorkOS id first; else by another id the chat answers to (the SDK's, after a
 * rekey), and then only when exactly one live turn answers to it, so an ambiguous id resolves
 * nothing rather than the first match. The caller still checks the principal names its chat.
 *
 * @param chatId - The chat's current id, as the caller bar resolved it.
 * @throws When the turn that registered it has been retired, as its own MCP tools would.
 */
export async function chatPrincipalFor(chatId: string): Promise<ServerPrincipalProof | undefined> {
  const direct = live.get(chatId);
  if (direct) return direct.resolve();
  const matches = [...live.values()].filter((candidate) => candidate.answersTo(chatId));
  return matches.length === 1 ? matches[0]!.resolve() : undefined;
}
