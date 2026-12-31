/**
 * The one check behind a carried hold (spec `fewer-asks` §8.2 part c, §8.2.1 option 1): whether a
 * source a chat read still blocks, decided now, against the owner's trusted list as it is now.
 * Trusting a place later stops it blocking; removing it blocks again. Nothing is copied into a
 * chat's record: the record keeps every source as itself, and this reads the list each time.
 *
 * Two callers, one rule:
 *
 * - the receiver's same-source write back (`../marks-from.ts`): every source, its own and the carried
 *   ones, must be the connection written to or pass here;
 * - the sender (`../chat-outside-words.ts`): a chat that read something, all of it passing here,
 *   gives no hold.
 *
 * Fails closed. A source blocks when it is `unknown`, a `carried` mark, or anything else no entry
 * can name; when it lacks what its match needs (a host read alone, a real path); when the agent is
 * not named or not one the owner made (`trusted-sources.ts`, §7.3); or when the list can't be read.
 *
 * @module services/core/turn-power/mark-record/source-blocks
 */
import type { TrustedSource } from '@dorkos/shared/permissions';
import { outsideTextOffFor, trustedSourceFor } from './trusted-sources.js';
import type { ReadMarkSource } from './mark-source.js';

/**
 * The trusted entry that lets a source pass now, or `undefined` when none does. An Off switch
 * passes any named read with no entry ({@link sourcePasses}).
 *
 * @param source - What the chat read.
 * @param agentPath - The agent judged, from its verified identity.
 */
export function trustedEntryNow(
  source: ReadMarkSource,
  agentPath: string | undefined
): TrustedSource | undefined {
  return trustedSourceFor(source, { agentPath });
}

/**
 * Whether a source passes now: the owner trusts it for this agent, or the agent's switch is Off
 * and it is a read DorkOS can name. `unknown` never passes.
 *
 * @param source - What the chat read.
 * @param agentPath - The agent judged, from its verified identity.
 */
function sourcePasses(source: ReadMarkSource, agentPath: string | undefined): boolean {
  if (source.kind === 'unknown') return false;
  return trustedEntryNow(source, agentPath) !== undefined || outsideTextOffFor(agentPath);
}

/**
 * Whether a source blocks a write back to connection C without a card: it is not C's own
 * connector, and does not pass now ({@link sourcePasses}).
 *
 * @param source - What the chat read, or a carried source.
 * @param connectionId - The connection C the call writes to.
 * @param agentPath - The writing agent, from its verified identity.
 */
export function sourceBlocksWriteTo(
  source: ReadMarkSource,
  connectionId: string,
  agentPath: string | undefined
): boolean {
  if (source.kind === 'connector' && source.connectionId === connectionId) return false;
  return !sourcePasses(source, agentPath);
}

/**
 * Whether a chat's ever-read set passes whole: it names at least one source, and every one passes
 * now. An empty or unrecorded set never does (§8.2, condition 2).
 *
 * @param sources - The set, or `undefined` when it was not recorded.
 * @param agentPath - The agent judged, from its verified identity.
 * @param trustedOnly - Count only sources on the owner's trusted list, whatever the agent's switch.
 */
export function everySourcePasses(
  sources: readonly ReadMarkSource[] | undefined,
  agentPath: string | undefined,
  trustedOnly = false
): boolean {
  if (sources === undefined || sources.length === 0) return false;
  return sources.every((source) =>
    trustedOnly
      ? source.kind !== 'unknown' && trustedEntryNow(source, agentPath) !== undefined
      : sourcePasses(source, agentPath)
  );
}
