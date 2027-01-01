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
  addEverOutside,
  carryEverOutside,
  carryWorkWords,
  chatKeyLimit,
  copySourcesTo,
  lastTurnLevelOf,
  markRunningTurnOutsider,
  type ReadMarkSource,
  type SavedWorkKind,
} from '../turn-power/outsider-turn.js';
import type { CarriedIn } from '../turn-power/live-outsider-turns.js';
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
  options?: { carried?: CarriedIn }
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
  const carried = sources.map((source) => ({ source, carried: true as const }));
  markCallerTurnPassedOn(caller, { sources: carried, saved: [] }, tool);
}

/** What a read of words other chats wrote passes on to its reader. */
export interface PassedOn {
  /** Each source, with how the reader notes it. */
  sources: readonly { source: ReadMarkSource; carried: CarriedIn }[];
  /** What the writing chats' saved records named, for the reader's own record: it marks nothing. */
  saved: readonly ReadMarkSource[];
}

/**
 * {@link markCallerTurnWithSources} for words kept with their writer chats' saved records: those
 * are added to the reader's record too, even when the words pass on no source now.
 *
 * @param caller - The verified call.
 * @param passed - What the read passes on.
 * @param tool - The DorkOS read that returned the words.
 */
export function markCallerTurnPassedOn(caller: CallerTurn, passed: PassedOn, tool: string): void {
  const { principalTurn } = principalTurnOf(caller.serverPrincipal);
  for (const reader of new Set([principalTurn?.sessionId, caller.sessionId]))
    if (reader) addEverOutside(reader, passed.saved);
  for (const { source, carried } of passed.sources)
    markCallerTurnOutsider(caller, { ...source, tool }, { carried });
}

/**
 * Mark the caller's turn for a DorkOS read of other chats' words (`chat_read`, a title), as
 * {@link markCallerTurnWithSources} does with each chat's sources. Each chat's saved record is
 * copied to the caller's too, even when the chat passes on no source now.
 *
 * @param caller - The verified call.
 * @param chats - The chats whose words the read returned.
 * @param tool - The DorkOS read that returned them.
 */
export function markCallerTurnReadingChats(
  caller: CallerTurn,
  chats: readonly string[],
  tool: string
): void {
  const { principalTurn } = principalTurnOf(caller.serverPrincipal);
  const readers = [principalTurn?.sessionId, caller.sessionId];
  for (const chat of chats) {
    for (const { source, carried } of copySourcesTo(readers, chat)) {
      markCallerTurnOutsider(caller, { ...source, tool }, { carried });
    }
  }
}

/**
 * Add to the caller's own record where the words of the saved work it gets back came from
 * (`mark-record/work-words.ts`). A record only: it marks nothing.
 *
 * @param caller - The verified call.
 * @param kind - What the work is.
 * @param ids - The pieces of work handed back.
 */
export function recordCallerReadWork(
  caller: CallerTurn,
  kind: SavedWorkKind,
  ids: readonly string[]
): void {
  const { principalTurn } = principalTurnOf(caller.serverPrincipal);
  for (const reader of new Set([principalTurn?.sessionId, caller.sessionId]))
    if (reader) for (const id of ids) carryWorkWords(kind, id, reader);
}

/**
 * Copy the saved records of the chats whose words a read hands back to the caller's own. A record
 * only: it marks nothing.
 *
 * @param caller - The verified call.
 * @param chats - The chats that wrote them; `undefined` for one no longer on record.
 */
export function recordCallerReadChats(
  caller: CallerTurn,
  chats: readonly (string | undefined)[]
): void {
  const { principalTurn } = principalTurnOf(caller.serverPrincipal);
  for (const reader of new Set([principalTurn?.sessionId, caller.sessionId]))
    if (reader) for (const chat of chats) carryEverOutside(chat, reader);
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
