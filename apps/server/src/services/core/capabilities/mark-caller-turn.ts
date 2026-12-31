/**
 * Mark the turn a verified call ran in as one that read outside text (DOR-3969, spec §4.7). The one
 * place every server-side read that hands an agent someone else's words marks from: a connected
 * app's read, and DorkOS's own tools that return outside text (`dorkos-tool-reads.ts`).
 *
 * Placed from what the server verified, never from the call's arguments: the turn the runtime
 * principal is bound to, and the session the surface named. A call with neither (a person on the
 * HTTP API) marks nothing.
 *
 * @module services/core/capabilities/mark-caller-turn
 */
import type { ServerPrincipalProof } from '../connections-lease/index.js';
import {
  chatKeyLimit,
  lastTurnLevelOf,
  markRunningTurnOutsider,
  type ReadMarkSource,
} from '../turn-power/outsider-turn.js';
import { principalTurnOf } from './marked-turn-holds.js';

/** What a verified call says about the turn it ran in. */
export interface CallerTurn {
  /** The server principal the surface verified, if any. */
  serverPrincipal?: ServerPrincipalProof;
  /** The session the surface named, if any. */
  sessionId?: string;
  /** The calling agent's verified identity, if any. */
  identity?: { agentPath?: string } | null;
}

/**
 * Mark the caller's running turn, under every id the call verified.
 *
 * @param caller - The verified call.
 * @param source - Where the text came from (DOR-4794). Name it from what the server verified,
 *   never from the call's arguments; a caller that names none is recorded as unknown.
 * @param options - `carried: true` for a source that came in with another chat's words.
 */
export function markCallerTurnOutsider(
  caller: CallerTurn,
  source?: ReadMarkSource,
  options?: { carried?: boolean }
): void {
  const { principalTurn } = principalTurnOf(caller.serverPrincipal);
  if (principalTurn) {
    markRunningTurnOutsider(principalTurn.sessionId, principalTurn.agentPath, source, options);
  }
  if (caller.sessionId && caller.sessionId !== principalTurn?.sessionId) {
    markRunningTurnOutsider(caller.sessionId, caller.identity?.agentPath, source, options);
  }
}

/**
 * Add to the caller's turn the sources of what a DorkOS read returned (spec `fewer-asks` §8.2.1,
 * option 2): each one as a read of its own, so each is judged alone against the trusted list and
 * writes its own `turn.marked` row, and nothing at all for a read whose words came from the team.
 * Each source keeps where it came from and is named for the read that passed it on, so the record
 * says which DorkOS read brought it in.
 *
 * @param caller - The verified call.
 * @param sources - The sources of what the read returned, from what the server keeps.
 * @param tool - The DorkOS read that returned them.
 */
export function markCallerTurnWithSources(
  caller: CallerTurn,
  sources: readonly ReadMarkSource[],
  tool: string
): void {
  // Carried: when these words first came in is their first reader's to know, not this read's.
  for (const source of sources)
    markCallerTurnOutsider(caller, { ...source, tool }, { carried: true });
}

/**
 * Whether DorkOS recorded a turn in this chat, so it knows what started it.
 *
 * @param sessionId - The chat the call came from, from the verified caller.
 */
export function hasRecordedTurn(sessionId: string): boolean {
  return lastTurnLevelOf(sessionId) !== undefined;
}

/**
 * Whether an API key below Full autonomy started the chat's latest turn, or work that turn carries
 * on. A record of it that cannot be read counts as one.
 *
 * @param sessionId - The chat, from the verified caller.
 */
export function ranUnderKeyLimit(sessionId: string): boolean {
  return chatKeyLimit(sessionId) !== undefined;
}
